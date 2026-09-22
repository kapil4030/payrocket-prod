/**
 * The LIVE board — every job with its crew and assignees, straight from the
 * job_with_assignees view (0003) through RLS. Two views on the same data:
 * List (grouped by day, unscheduled floats to the top so it never hides) and
 * Board (docs/15 P0.2 — a day's who's-free grid across the whole crew, so a
 * shop running more than one job a day can actually see its day at a glance;
 * "Plan my week" already existed with nowhere for its result to land). Tap
 * through for actions either way.
 */
import { useRouter } from 'expo-router';
import React, { useState } from 'react';
import { Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native';

import type { PlanWeekResult } from '@field-os/client';

import { AvailabilityGrid, type GridPerson } from '@/components/AvailabilityGrid';
import { addDaysStr, formatDayLabel, ymd } from '@/components/schedule-shared';
import { useCommand, useSelect } from '@/lib/data';
import { notify } from '@/lib/notice';
import { useSession } from '@/lib/session-context';
import { Colors, FontSizes, Radius, Spacing } from '@/lib/theme';
import { Badge, Button, Card, Empty, ErrorNote, Loading, SectionLabel } from '@/lib/ui';

export interface Assignee {
  user_id: string;
  name: string;
  role: 'lead' | 'member';
  clock_in_at: string | null;
  clock_out_at: string | null;
}

export interface BoardRow {
  id: string;
  customer_id: string;
  crew_id: string | null;
  title: string;
  trade: string;
  status: 'unscheduled' | 'scheduled' | 'en_route' | 'in_progress' | 'completed' | 'invoiced' | 'paid';
  date: string | null;
  start_at: string | null;
  end_at: string | null;
  crew_name: string | null;
  crew_color: string | null;
  customer_name: string;
  assignees: Assignee[];
}

export const STATUS_TONE: Record<BoardRow['status'], 'info' | 'success' | 'warning' | 'danger'> = {
  unscheduled: 'warning', scheduled: 'info', en_route: 'info', in_progress: 'warning',
  completed: 'success', invoiced: 'success', paid: 'success',
};

export const STATUS_LABEL: Record<BoardRow['status'], string> = {
  unscheduled: 'Unscheduled', scheduled: 'Scheduled', en_route: 'En route', in_progress: 'In progress',
  completed: 'Completed', invoiced: 'Invoiced', paid: 'Paid',
};

function dayLabel(date: string | null, today: string): string {
  if (!date) return 'Needs a slot';
  if (date === today) return 'Today';
  const t = new Date(`${today}T00:00:00`);
  t.setDate(t.getDate() + 1);
  if (date === t.toISOString().slice(0, 10)) return 'Tomorrow';
  return new Date(`${date}T00:00:00`).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
}

export function JobCard({ job, onPress }: { job: BoardRow; onPress: () => void }) {
  return (
    <Pressable onPress={onPress} accessibilityRole="button" accessibilityLabel={`Open job ${job.title}`}>
      <Card>
        <View style={styles.row}>
          <View style={[styles.crewDot, { backgroundColor: job.crew_color ?? Colors.line }]} />
          <View style={{ flex: 1 }}>
            <Text style={styles.title}>{job.title}</Text>
            <Text style={styles.meta}>
              {job.customer_name}
              {job.crew_name ? ` · ${job.crew_name}` : ''}
              {job.assignees.length > 0 ? ` · ${job.assignees.map((a) => a.name.split(' ')[0]).join(', ')}` : ' · no one assigned'}
            </Text>
          </View>
          <Badge label={STATUS_LABEL[job.status]} tone={STATUS_TONE[job.status]} />
        </View>
      </Card>
    </Pressable>
  );
}

export default function JobsScreen() {
  const jobs = useSelect<BoardRow>('job_with_assignees', 'select=*&order=date.asc.nullsfirst,status');
  const router = useRouter();
  const cmd = useCommand();
  const session = useSession();
  const canPlan = session.actor?.role === 'owner' || session.actor?.role === 'dispatcher';
  const [plan, setPlan] = useState<PlanWeekResult | null>(null);
  const today = new Date().toISOString().slice(0, 10);
  const [view, setView] = useState<'list' | 'board'>('list');
  const [boardDate, setBoardDate] = useState(() => ymd(new Date()));
  // Board is who's-free across the WHOLE crew for a day, so it includes the
  // owner too — same solo-shop reasoning as the per-job dispatch grid.
  const boardTechs = useSelect<GridPerson>('app_user', 'select=id,name,role&role=in.(technician,owner)&order=name');

  const active = jobs.rows.filter((j) => j.status !== 'paid');
  const groups = new Map<string, BoardRow[]>();
  for (const j of active) {
    const key = dayLabel(j.date, today);
    groups.set(key, [...(groups.get(key) ?? []), j]);
  }

  async function planMyWeek() {
    const out = await cmd.run('schedule.planWeek', { startDate: today, days: 5 });
    if (out) setPlan(out);
  }

  async function applyPlan() {
    if (!plan || plan.moves.length === 0) return;
    const out = await cmd.run('schedule.applyPlan', { moves: plan.moves.map((m) => ({ jobId: m.jobId, toDate: m.toDate })) });
    if (out) {
      setPlan(null);
      notify(`Plan applied — ${out.applied} job${out.applied === 1 ? '' : 's'} moved${out.skipped.length ? `, ${out.skipped.length} skipped (changed since planning)` : ''}. The board below is the new week.`);
    }
  }

  return (
    <ScrollView
      contentContainerStyle={styles.screen}
      refreshControl={<RefreshControl refreshing={jobs.loading} onRefresh={jobs.refresh} tintColor={Colors.navy} />}
    >
      {jobs.error ? <ErrorNote message={jobs.error} onRetry={jobs.refresh} /> : null}
      {cmd.error ? <ErrorNote message={cmd.error} onRetry={cmd.clearError} /> : null}

      {canPlan && (
        <View style={styles.viewToggleRow}>
          <View style={{ flex: 1 }}>
            <Button label={`List${view === 'list' ? ' ✓' : ''}`} variant={view === 'list' ? 'secondary' : 'ghost'} onPress={() => setView('list')} />
          </View>
          <View style={{ flex: 1 }}>
            <Button label={`Board${view === 'board' ? ' ✓' : ''}`} variant={view === 'board' ? 'secondary' : 'ghost'} onPress={() => setView('board')} />
          </View>
        </View>
      )}

      {canPlan && view === 'list' && !plan && (
        <Button label={cmd.busy ? 'Planning…' : '✨ Plan my week'} variant="secondary" onPress={planMyWeek} disabled={cmd.busy} />
      )}
      {view === 'list' && plan && (
        <Card>
          <Text style={styles.planTitle}>
            {plan.moves.length === 0
              ? 'Your week is already well planned — nothing worth moving.'
              : `Plan ready: ${plan.moves.length} move${plan.moves.length === 1 ? '' : 's'}, about ${Math.max(0, Math.round(plan.currentDrive - plan.plannedDrive))} min less driving.`}
          </Text>
          {plan.moves.map((m) => (
            <Text key={m.jobId} style={styles.planMove}>
              • {m.title} ({m.customerName}) — {m.fromDate ?? 'unscheduled'} → {m.toDate}
            </Text>
          ))}
          {plan.unplacedIds.length > 0 && (
            <Text style={[styles.planMove, { color: Colors.danger }]}>
              {plan.unplacedIds.length} job{plan.unplacedIds.length === 1 ? '' : 's'} did not fit and stay put.
            </Text>
          )}
          {plan.moves.length > 0 && (
            <Button label={cmd.busy ? 'Applying…' : 'Apply the plan'} onPress={applyPlan} disabled={cmd.busy} />
          )}
          <Button label="Dismiss" variant="ghost" onPress={() => setPlan(null)} />
        </Card>
      )}
      {view === 'list' ? (
        jobs.loading && jobs.rows.length === 0 ? (
          <Loading label="Loading the board…" />
        ) : active.length === 0 ? (
          <Empty message="No open jobs. Approve a quote and the job appears here." />
        ) : (
          [...groups.entries()].map(([label, rows]) => (
            <View key={label}>
              <SectionLabel>{`${label} · ${rows.length}`}</SectionLabel>
              {rows.map((job) => (
                <JobCard key={job.id} job={job} onPress={() => router.push(`/job/${job.id}`)} />
              ))}
            </View>
          ))
        )
      ) : (
        <>
          <View style={styles.dayNavRow}>
            <Pressable onPress={() => setBoardDate((d) => addDaysStr(d, -1))} accessibilityRole="button" accessibilityLabel="Previous day" style={styles.dayNavBtn}>
              <Text style={styles.dayNavText}>‹</Text>
            </Pressable>
            <Text style={styles.dayLabel}>{formatDayLabel(boardDate)}</Text>
            <Pressable onPress={() => setBoardDate((d) => addDaysStr(d, 1))} accessibilityRole="button" accessibilityLabel="Next day" style={styles.dayNavBtn}>
              <Text style={styles.dayNavText}>›</Text>
            </Pressable>
          </View>
          {boardTechs.rows.length === 0 ? (
            <Empty message={boardTechs.loading ? 'Loading the crew…' : 'No one schedulable yet — add a teammate under Team.'} />
          ) : (
            <AvailabilityGrid date={boardDate} people={boardTechs.rows} jobs={jobs.rows} onJobPress={(jobId) => router.push(`/job/${jobId}`)} />
          )}
          <Text style={styles.boardHint}>Tap a booked slot to open that job. Assign or reschedule from the job itself.</Text>
        </>
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  screen: { padding: Spacing.lg, paddingBottom: Spacing.xxxl },
  row: { flexDirection: 'row', alignItems: 'center', gap: Spacing.sm },
  crewDot: { width: 10, height: 34, borderRadius: Radius.pill },
  title: { fontSize: FontSizes.base, fontWeight: '800', color: Colors.ink },
  meta: { fontSize: FontSizes.xs, color: Colors.slate, marginTop: 1 },
  planTitle: { fontSize: FontSizes.sm, fontWeight: '800', color: Colors.ink, marginBottom: Spacing.xs },
  planMove: { fontSize: FontSizes.xs, color: Colors.slate, lineHeight: 18 },
  viewToggleRow: { flexDirection: 'row', gap: Spacing.xs, marginBottom: Spacing.sm },
  dayNavRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: Spacing.md, marginBottom: Spacing.sm },
  dayNavBtn: { paddingHorizontal: Spacing.md, paddingVertical: Spacing.xs },
  dayNavText: { fontSize: FontSizes.lg, fontWeight: '900', color: Colors.navy },
  dayLabel: { fontSize: FontSizes.sm, fontWeight: '800', color: Colors.ink, minWidth: 120, textAlign: 'center' },
  boardHint: { fontSize: FontSizes.xs, color: Colors.slate, marginTop: Spacing.xs, textAlign: 'center' },
});

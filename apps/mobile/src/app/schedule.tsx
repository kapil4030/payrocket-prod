/**
 * Schedule — the day/crew board as its own destination (docs/18 nav parity),
 * not just a toggle buried inside Jobs. Same DayBoard component the Jobs
 * tab's "Board" view uses (one grid, two entry points). "Plan my week" lives
 * here now too: it's schedule optimization, not a job-status view.
 */
import { useRouter } from 'expo-router';
import React, { useState } from 'react';
import { RefreshControl, ScrollView, StyleSheet, Text } from 'react-native';

import type { PlanWeekResult } from '@field-os/client';

import { DayBoard } from '@/components/DayBoard';
import { useCommand, useSelect } from '@/lib/data';
import { notify } from '@/lib/notice';
import { useSession } from '@/lib/session-context';
import { Colors, FontSizes, Spacing } from '@/lib/theme';
import { Button, Card, ErrorNote } from '@/lib/ui';
import type { BoardRow } from '@/app/(tabs)/jobs';

export default function ScheduleScreen() {
  const jobs = useSelect<BoardRow>('job_with_assignees', 'select=*&order=date.asc.nullsfirst,status');
  const router = useRouter();
  const cmd = useCommand();
  const session = useSession();
  const canPlan = session.actor?.role === 'owner' || session.actor?.role === 'dispatcher';
  const [plan, setPlan] = useState<PlanWeekResult | null>(null);
  const today = new Date().toISOString().slice(0, 10);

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

      {canPlan && !plan && (
        <Button label={cmd.busy ? 'Planning…' : '✨ Plan my week'} variant="secondary" onPress={planMyWeek} disabled={cmd.busy} />
      )}
      {plan && (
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

      <DayBoard jobs={jobs.rows} onJobPress={(jobId) => router.push(`/job/${jobId}`)} />
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  screen: { padding: Spacing.lg, paddingBottom: Spacing.xxxl },
  planTitle: { fontSize: FontSizes.sm, fontWeight: '800', color: Colors.ink, marginBottom: Spacing.xs },
  planMove: { fontSize: FontSizes.xs, color: Colors.slate, lineHeight: 18 },
});

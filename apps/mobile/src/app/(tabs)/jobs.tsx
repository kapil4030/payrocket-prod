/**
 * The LIVE board — every job with its crew and assignees, straight from the
 * job_with_assignees view (0003) through RLS. Grouped by day; unscheduled
 * work floats to the top so it never hides. Tap through for actions.
 */
import { useRouter } from 'expo-router';
import React from 'react';
import { Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native';

import { useSelect } from '@/lib/data';
import { Colors, FontSizes, Radius, Spacing } from '@/lib/theme';
import { Badge, Card, Empty, ErrorNote, Loading, SectionLabel } from '@/lib/ui';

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
  const today = new Date().toISOString().slice(0, 10);

  const active = jobs.rows.filter((j) => j.status !== 'paid');
  const groups = new Map<string, BoardRow[]>();
  for (const j of active) {
    const key = dayLabel(j.date, today);
    groups.set(key, [...(groups.get(key) ?? []), j]);
  }

  return (
    <ScrollView
      contentContainerStyle={styles.screen}
      refreshControl={<RefreshControl refreshing={jobs.loading} onRefresh={jobs.refresh} tintColor={Colors.navy} />}
    >
      {jobs.error ? <ErrorNote message={jobs.error} onRetry={jobs.refresh} /> : null}
      {jobs.loading && jobs.rows.length === 0 ? (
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
});

/**
 * Job detail — where the work actually moves. Advance walks the real status
 * machine (the SERVER enforces lead-only close; its refusal shows verbatim),
 * assignees clock in/out on their own visit, dispatch assigns a tech and
 * reschedules. Every action is a command; every reader refetches after.
 */
import { useLocalSearchParams } from 'expo-router';
import React, { useState } from 'react';
import { ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';

import { useCommand, useSelect } from '@/lib/data';
import { useSession } from '@/lib/session-context';
import { Colors, FontSizes, Radius, Spacing } from '@/lib/theme';
import { Badge, Button, Card, Empty, ErrorNote, Loading, SectionLabel } from '@/lib/ui';
import { STATUS_LABEL, STATUS_TONE } from './../(tabs)/jobs';
import type { BoardRow } from './../(tabs)/jobs';

const NEXT_ACTION: Partial<Record<BoardRow['status'], string>> = {
  scheduled: 'Head out (en route)',
  en_route: 'Arrived — start work',
  in_progress: 'Close the job',
};

interface TechRow { id: string; name: string; role: string }

export default function JobDetailScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const jobs = useSelect<BoardRow>('job_with_assignees', `id=eq.${id}`);
  const techs = useSelect<TechRow>('app_user', 'select=id,name,role&role=eq.technician&order=name');
  const cmd = useCommand();
  const session = useSession();
  const me = session.actor;
  const [newDate, setNewDate] = useState('');

  const job = jobs.rows[0];
  if (jobs.loading && !job) return <Loading label="Loading job…" />;
  if (!job) return <Empty message={jobs.error ?? 'Job not found (or not in your company).'} />;

  const myAssignment = job.assignees.find((a) => a.user_id === me?.actorId);
  const canDispatch = me?.role === 'owner' || me?.role === 'dispatcher';
  const nextLabel = NEXT_ACTION[job.status];

  return (
    <ScrollView contentContainerStyle={styles.screen}>
      {cmd.error ? <ErrorNote message={cmd.error} onRetry={cmd.clearError} /> : null}

      <Card>
        <View style={styles.head}>
          <View style={{ flex: 1 }}>
            <Text style={styles.title}>{job.title}</Text>
            <Text style={styles.meta}>{job.customer_name} · {job.trade}{job.date ? ` · ${job.date}` : ' · unscheduled'}</Text>
          </View>
          <Badge label={STATUS_LABEL[job.status]} tone={STATUS_TONE[job.status]} />
        </View>
        {nextLabel && (
          <Button
            label={cmd.busy ? 'Working…' : nextLabel}
            onPress={() => void cmd.run('job.advance', { jobId: job.id })}
            disabled={cmd.busy}
          />
        )}
        {job.status === 'unscheduled' && canDispatch && (
          <Text style={styles.hint}>Assign a tech below to put it on the board.</Text>
        )}
        {job.status === 'completed' && (
          <Button
            label={cmd.busy ? 'Working…' : 'Draft the invoice'}
            onPress={() => void cmd.run('invoice.createFromJob', { jobId: job.id })}
            disabled={cmd.busy}
          />
        )}
      </Card>

      <SectionLabel>Crew on this visit</SectionLabel>
      <Card>
        {job.assignees.length === 0 ? (
          <Text style={styles.meta}>No one assigned yet.</Text>
        ) : (
          job.assignees.map((a) => (
            <View key={a.user_id} style={styles.assigneeRow}>
              <Text style={styles.assigneeName}>{a.name}</Text>
              <Badge label={a.role === 'lead' ? 'Lead' : 'Member'} tone={a.role === 'lead' ? 'success' : 'info'} />
              <Text style={styles.meta}>
                {a.clock_out_at ? 'clocked out' : a.clock_in_at ? 'on the clock' : 'not clocked in'}
              </Text>
            </View>
          ))
        )}
        {myAssignment && !myAssignment.clock_out_at && (
          <Button
            label={cmd.busy ? 'Working…' : myAssignment.clock_in_at ? 'Clock out' : 'Clock in'}
            variant="secondary"
            onPress={() => void cmd.run(myAssignment.clock_in_at ? 'job.clockOut' : 'job.clockIn', { jobId: job.id })}
            disabled={cmd.busy}
          />
        )}
      </Card>

      {canDispatch && (
        <>
          <SectionLabel>Dispatch</SectionLabel>
          <Card>
            <Text style={styles.subhead}>Assign a technician</Text>
            {techs.rows.map((t) => (
              <Button
                key={t.id}
                label={t.name}
                variant="ghost"
                onPress={() => void cmd.run('job.assignTechnician', { jobId: job.id, technicianId: t.id, slot: job.date ? { date: job.date } : undefined })}
                disabled={cmd.busy}
              />
            ))}
            <Text style={[styles.subhead, { marginTop: Spacing.md }]}>Reschedule</Text>
            <TextInput
              style={styles.input}
              placeholder="YYYY-MM-DD"
              placeholderTextColor={Colors.gray}
              value={newDate}
              onChangeText={setNewDate}
              accessibilityLabel="New date"
            />
            <Button
              label={cmd.busy ? 'Working…' : 'Move to this date'}
              variant="secondary"
              onPress={() => {
                if (/^\d{4}-\d{2}-\d{2}$/.test(newDate)) void cmd.run('job.reschedule', { jobId: job.id, slot: { date: newDate } });
              }}
              disabled={cmd.busy || !/^\d{4}-\d{2}-\d{2}$/.test(newDate)}
            />
          </Card>
        </>
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  screen: { padding: Spacing.lg, paddingBottom: Spacing.xxxl },
  head: { flexDirection: 'row', alignItems: 'flex-start', gap: Spacing.sm, marginBottom: Spacing.sm },
  title: { fontSize: FontSizes.lg, fontWeight: '900', color: Colors.ink },
  meta: { fontSize: FontSizes.xs, color: Colors.slate, marginTop: 2 },
  hint: { fontSize: FontSizes.xs, color: Colors.slate, marginTop: Spacing.sm },
  subhead: { fontSize: FontSizes.sm, fontWeight: '800', color: Colors.ink },
  assigneeRow: { flexDirection: 'row', alignItems: 'center', gap: Spacing.sm, paddingVertical: Spacing.xs },
  assigneeName: { flex: 1, fontSize: FontSizes.sm, fontWeight: '700', color: Colors.ink },
  input: {
    borderWidth: 1, borderColor: Colors.line, borderRadius: Radius.md, paddingHorizontal: Spacing.md,
    paddingVertical: 9, fontSize: FontSizes.sm, color: Colors.ink, backgroundColor: Colors.paper, marginTop: Spacing.xs,
  },
});

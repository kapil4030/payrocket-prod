/**
 * Today — the signed-in person's day, as its own destination (docs/18 nav
 * parity), not folded into the Dashboard read. Same "My day" job list the
 * Dashboard has always shown (unchanged there too, so phone users who rely
 * on the Home tab keep seeing it until the tab bar itself is reshuffled),
 * plus the at-a-glance leads/overdue/quotes card that used to be Dashboard's
 * own "Today" section.
 */
import { useRouter } from 'expo-router';
import React from 'react';
import { ScrollView, StyleSheet, Text } from 'react-native';

import { useSelect } from '@/lib/data';
import { useSession } from '@/lib/session-context';
import { Colors, FontSizes, Spacing } from '@/lib/theme';
import { Button, Card, Empty, SectionLabel } from '@/lib/ui';
import { JobCard } from '@/app/(tabs)/jobs';
import type { BoardRow } from '@/app/(tabs)/jobs';

interface InboxRow { new_count: number; open_count: number; converted_30d: number }

export default function TodayScreen() {
  const session = useSession();
  const router = useRouter();
  const a = session.actor;
  const isTech = a?.role === 'technician';
  const inbox = useSelect<InboxRow>('lead_inbox');
  const box = inbox.rows[0];
  const overdue = useSelect<{ id: string }>('invoice', 'select=id&status=eq.overdue');
  const openQuotes = useSelect<{ id: string }>('estimate', 'select=id&status=eq.sent');
  const board = useSelect<BoardRow>('job_with_assignees', 'select=*&order=date.asc.nullsfirst');
  const today = new Date().toISOString().slice(0, 10);
  const myJobs = board.rows.filter(
    (j) =>
      j.assignees.some((x) => x.user_id === a?.actorId) &&
      j.status !== 'invoiced' && j.status !== 'paid' &&
      (j.date === today || j.date === null || j.status === 'en_route' || j.status === 'in_progress'),
  );

  return (
    <ScrollView contentContainerStyle={styles.screen}>
      <SectionLabel>{`My day · ${myJobs.length} job${myJobs.length === 1 ? '' : 's'}`}</SectionLabel>
      {myJobs.length === 0 ? (
        <Empty message={board.loading ? 'Loading your day…' : 'Nothing on your board today. Dispatch will assign you from the office.'} />
      ) : (
        myJobs.map((job) => <JobCard key={job.id} job={job} onPress={() => router.push(`/job/${job.id}`)} />)
      )}

      {!isTech && (
        <>
          <SectionLabel>At a glance</SectionLabel>
          <Card>
            {box ? (
              <Text style={styles.stat}>
                <Text style={styles.statNum}>{Number(box.new_count)}</Text> new lead{Number(box.new_count) === 1 ? '' : 's'} waiting ·{' '}
                {Number(box.open_count)} open · {Number(box.converted_30d)} converted in 30 days
              </Text>
            ) : (
              <Text style={styles.stat}>{inbox.loading ? 'Loading…' : 'No lead activity yet.'}</Text>
            )}
            <Button label="Open Leads" variant="secondary" onPress={() => router.push('/(tabs)/leads')} />
          </Card>

          {(overdue.rows.length > 0 || openQuotes.rows.length > 0) && (
            <Card>
              {overdue.rows.length > 0 && (
                <Text style={[styles.stat, { color: Colors.danger }]}>
                  <Text style={styles.statNum}>{overdue.rows.length}</Text> overdue invoice{overdue.rows.length === 1 ? '' : 's'} — worth a call today.
                </Text>
              )}
              {openQuotes.rows.length > 0 && (
                <Text style={styles.stat}>
                  <Text style={styles.statNum}>{openQuotes.rows.length}</Text> quote{openQuotes.rows.length === 1 ? '' : 's'} awaiting the customer's answer.
                </Text>
              )}
              {overdue.rows.length > 0 && <Button label="Open Money" variant="ghost" onPress={() => router.push('/(tabs)/money')} />}
            </Card>
          )}
        </>
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  screen: { padding: Spacing.lg, paddingBottom: Spacing.xxxl },
  stat: { fontSize: FontSizes.sm, color: Colors.ink, marginBottom: Spacing.sm },
  statNum: { fontWeight: '900', fontSize: FontSizes.lg, color: Colors.accent },
});

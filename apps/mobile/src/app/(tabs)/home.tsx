import { useRouter } from 'expo-router';
import React from 'react';
import { ScrollView, StyleSheet, Text } from 'react-native';

import { useSelect } from '@/lib/data';
import { useSession, useSessionStore } from '@/lib/session-context';
import { Colors, FontSizes, Spacing } from '@/lib/theme';
import { Button, Card, SectionLabel } from '@/lib/ui';

interface InboxRow { new_count: number; open_count: number; converted_30d: number }

export default function HomeScreen() {
  const session = useSession();
  const store = useSessionStore();
  const router = useRouter();
  const a = session.actor;
  const inbox = useSelect<InboxRow>('lead_inbox');
  const box = inbox.rows[0];
  // Detector output, surfaced (0002 detectors flip these statuses daily).
  const overdue = useSelect<{ id: string }>('invoice', 'select=id&status=eq.overdue');
  const openQuotes = useSelect<{ id: string }>('estimate', 'select=id&status=eq.sent');

  async function signOut() {
    await store.signOut();
    router.replace('/sign-in');
  }

  return (
    <ScrollView contentContainerStyle={styles.screen}>
      <Text style={styles.hello}>{a ? `Hi, ${a.name.split(' ')[0]}` : 'Welcome'}</Text>
      {a && <Text style={styles.meta}>{a.tenantName} · {a.role}</Text>}

      <SectionLabel>Today</SectionLabel>
      <Card>
        {box ? (
          <Text style={styles.stat}>
            <Text style={styles.statNum}>{Number(box.new_count)}</Text> new lead{Number(box.new_count) === 1 ? '' : 's'} waiting ·{' '}
            {Number(box.open_count)} open · {Number(box.converted_30d)} converted in 30 days
          </Text>
        ) : (
          <Text style={styles.stat}>{inbox.loading ? 'Loading your day…' : 'No lead activity yet.'}</Text>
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

      <SectionLabel>Account</SectionLabel>
      <Card>
        {a && (
          <Text style={styles.meta}>
            Crew rules: {a.settings.commission_split} split · {a.settings.any_member_can_close ? 'any member closes' : 'lead-only close'}
          </Text>
        )}
        <Button label="Sign out" variant="ghost" onPress={signOut} />
      </Card>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  screen: { padding: Spacing.lg },
  hello: { fontSize: FontSizes.xxl, fontWeight: '900', color: Colors.ink },
  meta: { fontSize: FontSizes.sm, color: Colors.slate, marginTop: 2, marginBottom: Spacing.sm },
  stat: { fontSize: FontSizes.sm, color: Colors.ink, marginBottom: Spacing.sm },
  statNum: { fontWeight: '900', fontSize: FontSizes.lg, color: Colors.accent },
});

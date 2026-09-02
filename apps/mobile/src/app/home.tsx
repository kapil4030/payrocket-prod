import { useRouter } from 'expo-router';
import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { useSession, useSessionStore } from '@/lib/session-context';
import { Colors, FontSizes, Radius, Spacing } from '@/lib/theme';

/** Placeholder shell — replaced by the tabbed spine screens (batch C3+). */
export default function HomeScreen() {
  const session = useSession();
  const store = useSessionStore();
  const router = useRouter();
  const a = session.actor;

  async function signOut() {
    await store.signOut();
    router.replace('/sign-in');
  }

  return (
    <View style={styles.screen}>
      <View style={styles.card}>
        <Text style={styles.hello}>Signed in{a ? ` as ${a.name}` : ''}</Text>
        {a && (
          <Text style={styles.meta}>
            {a.tenantName} · {a.role} · split: {a.settings?.commission_split ?? 'hours'} ·{' '}
            {a.settings?.any_member_can_close ? 'any member closes' : 'lead-only close'}
          </Text>
        )}
        <Text style={styles.note}>
          Live spine screens (Leads, Jobs, Estimates, Invoices, Agent) land here next — this shell proves auth, the
          command door, and the session round-trip.
        </Text>
        <Pressable style={styles.button} onPress={signOut} accessibilityRole="button">
          <Text style={styles.buttonText}>Sign out</Text>
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: Colors.paper, padding: Spacing.lg },
  card: { backgroundColor: Colors.white, borderRadius: Radius.lg, padding: Spacing.xl },
  hello: { fontSize: FontSizes.xl, fontWeight: '900', color: Colors.ink },
  meta: { fontSize: FontSizes.sm, color: Colors.slate, marginTop: Spacing.xs },
  note: { fontSize: FontSizes.sm, color: Colors.slate, marginTop: Spacing.lg, lineHeight: 20 },
  button: { marginTop: Spacing.xl, backgroundColor: Colors.navy, borderRadius: Radius.md, paddingVertical: Spacing.md, alignItems: 'center', alignSelf: 'flex-start', paddingHorizontal: Spacing.xl },
  buttonText: { color: Colors.white, fontWeight: '800' },
});

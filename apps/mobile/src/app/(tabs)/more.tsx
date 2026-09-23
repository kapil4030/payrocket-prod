/**
 * More — the owner's operating rules and team links. The Assistant's
 * proposal queue and the trust dial moved to their own first-class Agent
 * tab (Sep 22, ported from the prototype) — the product's differentiator
 * deserves its own screen, not a section three scrolls down here.
 * Crew rules: commission split + who may close a job — settings.update,
 * owner-only (the server refuses anyone else; the UI hides it too).
 */
import React from 'react';
import { ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { useRouter } from 'expo-router';

import { useCommand, useSelect } from '@/lib/data';
import { notify } from '@/lib/notice';
import { useSession, useSessionStore } from '@/lib/session-context';
import { Colors, FontSizes, Spacing } from '@/lib/theme';
import { Button, Card, ErrorNote, SectionLabel } from '@/lib/ui';

const SPLITS = ['hours', 'equal', 'role'] as const;

// Mirror of the server's role defaults (commands/notify.ts) so the toggles
// read true before anyone has ever saved a preference.
const NOTIFY_ROLE_DEFAULTS: Record<string, Record<'leads' | 'payments' | 'failures', boolean>> = {
  owner: { leads: true, payments: true, failures: true },
  dispatcher: { leads: true, payments: false, failures: false },
  technician: { leads: false, payments: false, failures: false },
};
const NOTIFY_ROWS = [
  { key: 'leads' as const, label: 'New leads', sub: 'a text the moment work comes in' },
  { key: 'payments' as const, label: 'Payments', sub: 'a text when money lands' },
  { key: 'failures' as const, label: 'Failed automations', sub: 'a text when the assistant hits a wall' },
];

export default function MoreScreen() {
  const session = useSession();
  const store = useSessionStore();
  const router = useRouter();
  const cmd = useCommand();
  const me = session.actor;
  const isStaff = me?.role === 'owner' || me?.role === 'dispatcher';
  // My notification switches (0015): stored overrides beat role defaults.
  const myRow = useSelect<{ id: string; notify_prefs: Partial<Record<'leads' | 'payments' | 'failures', boolean>> | null }>(
    'app_user', `id=eq.${me?.actorId ?? 'none'}&select=id,notify_prefs`,
  );
  const notifyOn = (k: 'leads' | 'payments' | 'failures'): boolean => {
    const explicit = myRow.rows[0]?.notify_prefs?.[k];
    if (typeof explicit === 'boolean') return explicit;
    return NOTIFY_ROLE_DEFAULTS[me?.role ?? 'technician']?.[k] ?? false;
  };

  async function signOut() {
    await store.signOut();
    router.replace('/sign-in');
  }

  return (
    <ScrollView contentContainerStyle={styles.screen}>
      {cmd.error ? <ErrorNote message={cmd.error} onRetry={cmd.clearError} /> : null}

      {/* Phone quick links -- these also live in the desktop sidebar
          (docs/18-app-nav-parity.md); the bottom tab bar itself is
          unchanged for now, so More is how a phone reaches them. */}
      <SectionLabel>Quick links</SectionLabel>
      <Card>
        <Button label="Today" variant="secondary" onPress={() => router.push('/today')} />
        <Button label="Schedule" variant="secondary" onPress={() => router.push('/schedule')} />
        <Button label="Work" variant="secondary" onPress={() => router.push('/work')} />
        <Button label="Messages" variant="secondary" onPress={() => router.push('/messages')} />
        <Button label="Time off" variant="secondary" onPress={() => router.push('/time-off')} />
      </Card>

      {isStaff && (
        <>
          <SectionLabel>AI Assistant</SectionLabel>
          <Card>
            <Text style={styles.meta}>
              The needs-approval queue, decision trail, and trust dial moved to their own Agent tab.
            </Text>
            <Button label="Open Agent" variant="secondary" onPress={() => router.push('/(tabs)/agent')} />
          </Card>
        </>
      )}

      {me?.role === 'owner' && (
        <>
          <SectionLabel>Crew rules</SectionLabel>
          <Card>
            <Text style={styles.subhead}>Commission split</Text>
            <Text style={styles.meta}>How multi-person job revenue divides for pay.</Text>
            <View style={styles.splitRow}>
              {SPLITS.map((s) => (
                <View key={s} style={{ flex: 1 }}>
                  <Button
                    label={`${s}${me.settings.commission_split === s ? ' ✓' : ''}`}
                    variant={me.settings.commission_split === s ? 'secondary' : 'ghost'}
                    onPress={() => void cmd.run('settings.update', { commissionSplit: s }).then((r) => r && store.reloadActor())}
                    disabled={cmd.busy}
                  />
                </View>
              ))}
            </View>
            <Text style={[styles.subhead, { marginTop: Spacing.md }]}>Review link</Text>
            <Text style={styles.meta}>Where happy customers land (your Google or Yelp review URL). When set, a paid invoice triggers a thank-you text with this link — the assistant handles it, the Agent tab's trust dial governs it.</Text>
            <TextInput
              style={styles.linkInput}
              defaultValue={me.settings.review_link ?? ''}
              placeholder="https://g.page/r/your-business/review"
              placeholderTextColor={Colors.gray}
              autoCapitalize="none"
              onEndEditing={(ev) => {
                const v = ev.nativeEvent.text.trim();
                void cmd.run('settings.update', { reviewLink: v }).then((r) => {
                  if (r) { notify(v ? 'Review link saved — paid invoices now earn you reviews.' : 'Review asks turned off.'); void store.reloadActor(); }
                });
              }}
            />
            <Text style={[styles.subhead, { marginTop: Spacing.md }]}>Who can close a job</Text>
            <Button
              label={me.settings.any_member_can_close ? 'Any crew member (tap for lead-only)' : 'Crew lead only (tap to allow any member)'}
              variant="ghost"
              onPress={() => void cmd.run('settings.update', { anyMemberCanClose: !me.settings.any_member_can_close }).then((r) => r && store.reloadActor())}
              disabled={cmd.busy}
            />
          </Card>
        </>
      )}

      {isStaff && (
        <>
          <SectionLabel>Team</SectionLabel>
          <Card>
            <Button label="People & crews" variant="secondary" onPress={() => router.push('/team')} />
            <Button label="Price book" variant="secondary" onPress={() => router.push('/pricebook')} />
            <Button label="Activity trail" variant="ghost" onPress={() => router.push('/activity')} />
            <Button label="Reports" variant="ghost" onPress={() => router.push('/reports')} />
          </Card>
        </>
      )}

      {me?.role === 'owner' && (
        <>
          <SectionLabel>Website</SectionLabel>
          <Card>
            <Text style={styles.meta}>Your public site — tell customers about your business and take service requests online.</Text>
            <Button label="Edit your website" variant="secondary" onPress={() => router.push('/website')} />
          </Card>
        </>
      )}

      <SectionLabel>My hours</SectionLabel>
      <Card>
        <Text style={styles.meta}>Every shift you've clocked, totaled by week.</Text>
        <Button label="View my hours" variant="secondary" onPress={() => router.push('/timesheets')} />
      </Card>

      <SectionLabel>My notifications</SectionLabel>
      <Card>
        <Text style={styles.meta}>Which texts reach your phone once the shop's number is live.</Text>
        {NOTIFY_ROWS.map((row) => (
          <View key={row.key} style={styles.notifyRow}>
            <View style={{ flex: 1 }}>
              <Text style={styles.notifyLabel}>{row.label}</Text>
              <Text style={styles.meta}>{row.sub}</Text>
            </View>
            <Button
              label={notifyOn(row.key) ? 'On' : 'Off'}
              variant={notifyOn(row.key) ? 'secondary' : 'ghost'}
              onPress={() => {
                void cmd.run('user.setNotifyPrefs', { prefs: { [row.key]: !notifyOn(row.key) } })
                  .then((r) => { if (r) myRow.refresh(); });
              }}
              disabled={cmd.busy}
            />
          </View>
        ))}
      </Card>

      <SectionLabel>Account</SectionLabel>
      <Card>
        {me && <Text style={styles.meta}>{me.name} · {me.role} · {me.tenantName}</Text>}
        <Button label="Sign out" variant="ghost" onPress={signOut} />
      </Card>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  linkInput: { borderWidth: 1, borderColor: Colors.line, borderRadius: 10, backgroundColor: Colors.white, paddingHorizontal: Spacing.sm, paddingVertical: Spacing.sm, fontSize: FontSizes.sm, color: Colors.ink, marginTop: Spacing.xs },
  screen: { padding: Spacing.lg, paddingBottom: Spacing.xxxl },
  meta: { fontSize: FontSizes.xs, color: Colors.slate, marginTop: 1, marginBottom: Spacing.xs },
  subhead: { fontSize: FontSizes.sm, fontWeight: '800', color: Colors.ink },
  splitRow: { flexDirection: 'row', gap: Spacing.xs, marginTop: Spacing.xs },
  notifyRow: { flexDirection: 'row', alignItems: 'center', gap: Spacing.md, paddingVertical: Spacing.xs },
  notifyLabel: { fontSize: FontSizes.base, fontWeight: '700', color: Colors.ink },
});

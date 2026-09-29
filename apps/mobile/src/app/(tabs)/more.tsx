/**
 * More — settings, team links, and sign-out; reached from a header button
 * on every tab (docs/19 #2), not a tab slot of its own, so the bottom bar
 * stays exactly the sidebar's 7-item (staff) / 6-item (tech) primary list.
 * Schedule/Work/Inbox moved off this screen's old "Quick links" onto real
 * tabs for everyone; "My hours"/"Time off" stay here for staff only — tech
 * already has Time and Time off as their own tabs.
 * Crew rules: commission split + who may close a job — settings.update,
 * owner-only (the server refuses anyone else; the UI hides it too).
 */
import React from 'react';
import { ScrollView, Text, TextInput, View } from 'react-native';
import { useRouter } from 'expo-router';

import { useCommand, useSelect } from '@/lib/data';
import { notify } from '@/lib/notice';
import { useSession, useSessionStore } from '@/lib/session-context';
import { FontSizes, Spacing, useThemeColors, useThemedStyles } from '@/lib/theme';
import type { ColorTokens } from '@/lib/theme';
import { Button, Card, ErrorNote, SectionLabel } from '@/lib/ui';

/** bps ↔ the percent string an owner actually types (1025 ↔ "10.25"). */
function bpsToPercentStr(bps: number): string {
  return bps === 0 ? '' : (bps / 100).toString();
}
function percentStrToBps(s: string): number | null {
  const trimmed = s.trim();
  if (trimmed === '') return 0;
  const n = Number(trimmed);
  if (!Number.isFinite(n) || n < 0 || n > 20) return null;
  return Math.round(n * 100);
}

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
  const Colors = useThemeColors();
  const styles = useThemedStyles(makeStyles);
  const me = session.actor;
  const isStaff = me?.role === 'owner' || me?.role === 'dispatcher';
  const isTech = me?.role === 'technician';
  const [taxErr, setTaxErr] = React.useState<string | null>(null);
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
            <Text style={[styles.subhead, { marginTop: Spacing.md }]}>Sales tax rate</Text>
            <Text style={styles.meta}>
              Applied to every new quote and invoice at the moment it's created — a later change here never
              rewrites a quote a customer already saw. Leave blank if you don't charge sales tax.
            </Text>
            <View style={styles.taxRow}>
              <TextInput
                style={[styles.linkInput, { flex: 1, marginTop: 0 }]}
                defaultValue={bpsToPercentStr(me.settings.tax_rate_bps)}
                onChangeText={() => setTaxErr(null)}
                placeholder="0.0"
                placeholderTextColor={Colors.gray}
                keyboardType="decimal-pad"
                accessibilityLabel="Sales tax rate percent"
                onEndEditing={(ev) => {
                  const bps = percentStrToBps(ev.nativeEvent.text);
                  if (bps === null) { setTaxErr('Enter a percent between 0 and 20, like 8.5'); return; }
                  void cmd.run('settings.update', { taxRateBps: bps }).then((r) => {
                    if (r) { notify(bps === 0 ? 'Sales tax turned off for new quotes and invoices.' : `Sales tax set to ${(bps / 100).toFixed(2)}% for new quotes and invoices.`); void store.reloadActor(); }
                  });
                }}
              />
              <Text style={styles.meta}>%</Text>
            </View>
            {taxErr ? <Text style={[styles.meta, { color: Colors.danger }]}>{taxErr}</Text> : null}
            <Text style={[styles.subhead, { marginTop: Spacing.md }]}>Partial payments</Text>
            <Text style={styles.meta}>
              Let a customer pay part of an invoice from their link instead of the full balance. You can
              always record a partial payment yourself either way, and a deposit is always paid in full.
            </Text>
            <Button
              label={me.settings.allow_partial_payments ? 'Customers may pay in part (tap to require full payment)' : 'Full payment required online (tap to allow partial)'}
              variant="ghost"
              onPress={() => void cmd.run('settings.update', { allowPartialPayments: !me.settings.allow_partial_payments }).then((r) => r && store.reloadActor())}
              disabled={cmd.busy}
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

      {!isTech && (
        <>
          <SectionLabel>My hours</SectionLabel>
          <Card>
            <Text style={styles.meta}>Every shift you've clocked, totaled by week.</Text>
            <Button label="View my hours" variant="secondary" onPress={() => router.push('/timesheets')} />
            <Button label="Time off" variant="ghost" onPress={() => router.push('/time-off')} />
          </Card>
        </>
      )}

      <SectionLabel>My notifications</SectionLabel>
      <Card>
        <Text style={styles.meta}>Which texts reach your phone. Texts go out from Payrocket's number; your own business number is an upgrade.</Text>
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

function makeStyles(Colors: ColorTokens) {
  return {
    linkInput: { borderWidth: 1, borderColor: Colors.line, borderRadius: 10, backgroundColor: Colors.white, paddingHorizontal: Spacing.sm, paddingVertical: Spacing.sm, fontSize: FontSizes.sm, color: Colors.ink, marginTop: Spacing.xs },
    screen: { padding: Spacing.lg, paddingBottom: Spacing.xxxl },
    meta: { fontSize: FontSizes.xs, color: Colors.slate, marginTop: 1, marginBottom: Spacing.xs },
    subhead: { fontSize: FontSizes.sm, fontWeight: '800' as const, color: Colors.ink },
    splitRow: { flexDirection: 'row' as const, gap: Spacing.xs, marginTop: Spacing.xs },
    taxRow: { flexDirection: 'row' as const, alignItems: 'center' as const, gap: Spacing.xs, marginTop: Spacing.xs },
    notifyRow: { flexDirection: 'row' as const, alignItems: 'center' as const, gap: Spacing.md, paddingVertical: Spacing.xs },
    notifyLabel: { fontSize: FontSizes.base, fontWeight: '700' as const, color: Colors.ink },
  };
}

/**
 * More — the Assistant's proposal queue and the owner's operating rules.
 *
 * Assistant: every pending proposal with its RATIONALE and trust level —
 * approving executes the action server-side through the same executor the
 * worker uses; dismissing stamps who said no. The decision trail (executed /
 * approved / dismissed) stays visible below.
 * Crew rules: commission split + who may close a job — settings.update,
 * owner-only (the server refuses anyone else; the UI hides it too).
 */
import React from 'react';
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { useRouter } from 'expo-router';

import { useCommand, useSelect } from '@/lib/data';
import { notify } from '@/lib/notice';
import { useSession, useSessionStore } from '@/lib/session-context';
import { Colors, FontSizes, Spacing } from '@/lib/theme';
import { Badge, Button, Card, Empty, ErrorNote, SectionLabel } from '@/lib/ui';

interface ProposalListRow {
  id: string;
  trust: 'auto' | 'draft' | 'human';
  status: 'pending' | 'executed' | 'approved' | 'dismissed' | 'failed';
  rationale: string;
  action: { kind: string; [k: string]: unknown };
  created_at: string;
}

const TRUST_TONE = { auto: 'success', draft: 'warning', human: 'danger' } as const;
const SPLITS = ['hours', 'equal', 'role'] as const;
const LEVELS = ['auto', 'draft', 'human'] as const;
const RANK = { auto: 0, draft: 1, human: 2 } as const;

/** The action kinds the dial governs, in plain words. */
const DIAL_KINDS: { kind: string; label: string }[] = [
  { kind: 'assign_job', label: 'Putting a tech on a job' },
  { kind: 'draft_invoice', label: 'Drafting invoices' },
  { kind: 'draft_estimate', label: 'Drafting quotes from new leads' },
  { kind: 'send_share_link', label: 'Texting customers their links' },
  { kind: 'send_reminder', label: 'Payment reminders' },
  { kind: 'send_review_ask', label: 'Review asks after payment' },
  { kind: 'reply_customer', label: 'Replying to customers' },
  { kind: 'notify_owner', label: 'Notifying you' },
];

function describeAction(a: ProposalListRow['action']): string {
  switch (a.kind) {
    case 'notify_owner': return String(a.title ?? 'Heads-up for the owner');
    case 'assign_job': return `Assign ${String(a.technicianName ?? 'a tech')} to a job`;
    case 'draft_invoice': return 'Draft the invoice for a finished job';
    case 'draft_estimate': return `Draft a quote: ${String(a.title ?? 'from a new lead')}`;
    case 'send_share_link': return `Text the ${String(a.shareKind ?? 'document')} link to the customer`;
    case 'send_reminder': return `Send a payment reminder (${String(a.channel ?? 'email')})`;
    case 'send_review_ask': return 'Text a review ask to a paying customer';
    case 'reply_customer': return 'Reply to a customer message';
    case 'page_oncall': return 'Page the on-call tech';
    case 'explain_cashflow': return 'Explain a cash-flow dip';
    default: return a.kind;
  }
}

export default function MoreScreen() {
  const session = useSession();
  const store = useSessionStore();
  const router = useRouter();
  const cmd = useCommand();
  const me = session.actor;
  const isStaff = me?.role === 'owner' || me?.role === 'dispatcher';

  const pending = useSelect<ProposalListRow>('proposal', 'select=id,trust,status,rationale,action,created_at&status=eq.pending&order=created_at.desc&limit=50');
  const decided = useSelect<ProposalListRow>('proposal', 'select=id,trust,status,rationale,action,created_at&status=neq.pending&order=created_at.desc&limit=15');
  const dial = useSelect<{ trust_overrides: Record<string, 'auto' | 'draft' | 'human'> }>('tenant', 'select=trust_overrides');
  const overrides = dial.rows[0]?.trust_overrides ?? {};

  async function tighten(kind: string, level: 'auto' | 'draft' | 'human') {
    const label = DIAL_KINDS.find((d) => d.kind === kind)?.label ?? kind;
    const ok = await cmd.run('settings.trust', { overrides: { [kind]: level } });
    if (ok) notify(`${label}: now ${level === 'human' ? 'always asks you first' : level === 'draft' ? 'drafts for your approval' : 'automatic'} — and it can only get stricter.`);
  }

  async function signOut() {
    await store.signOut();
    router.replace('/sign-in');
  }

  return (
    <ScrollView contentContainerStyle={styles.screen}>
      {cmd.error ? <ErrorNote message={cmd.error} onRetry={cmd.clearError} /> : null}

      {isStaff && (
        <>
          <SectionLabel>{`AI Assistant · ${pending.rows.length} waiting`}</SectionLabel>
          {pending.error ? <ErrorNote message={pending.error} onRetry={pending.refresh} /> : null}
          {pending.rows.length === 0 ? (
            <Empty message="Nothing waiting on you. The assistant acts on routine things automatically and asks here when a call is yours to make." />
          ) : (
            pending.rows.map((p) => (
              <Card key={p.id}>
                <View style={styles.propHead}>
                  <Text style={styles.propTitle}>{describeAction(p.action)}</Text>
                  <Badge label={p.trust} tone={TRUST_TONE[p.trust]} />
                </View>
                <Text style={styles.rationale}>{p.rationale}</Text>
                <Button
                  label={cmd.busy ? 'Working…' : 'Approve'}
                  onPress={() => void cmd.run('proposal.approve', { proposalId: p.id }).then((ok) => ok && notify('Done — the action ran and is on the activity trail.'))}
                  disabled={cmd.busy}
                />
                <Button label="Dismiss" variant="ghost" onPress={() => void cmd.run('proposal.dismiss', { proposalId: p.id }).then((ok) => ok && notify('Dismissed — nothing was done, and your no is on record.'))} disabled={cmd.busy} />
              </Card>
            ))
          )}

          {decided.rows.length > 0 && (
            <>
              <SectionLabel>Decision trail</SectionLabel>
              <Card style={{ paddingVertical: Spacing.xs }}>
                {decided.rows.map((p, i) => (
                  <View key={p.id} style={[styles.trailRow, i < decided.rows.length - 1 && styles.rowBorder]}>
                    <View style={{ flex: 1 }}>
                      <Text style={styles.trailTitle}>{describeAction(p.action)}</Text>
                      <Text style={styles.meta}>{new Date(p.created_at).toLocaleString()}</Text>
                    </View>
                    <Badge
                      label={p.status}
                      tone={p.status === 'dismissed' || p.status === 'failed' ? 'danger' : 'success'}
                    />
                  </View>
                ))}
              </Card>
            </>
          )}
        </>
      )}

      {me?.role === 'owner' && (
        <>
          <SectionLabel>Assistant trust</SectionLabel>
          <Card>
            <Text style={styles.meta}>
              How much the assistant may do on its own, per action. The dial only tightens — it can never be loosened, and the database itself enforces that.
            </Text>
            {DIAL_KINDS.map(({ kind, label }) => {
              const current = overrides[kind];
              return (
                <View key={kind} style={styles.dialRow}>
                  <Text style={styles.dialLabel}>{label}</Text>
                  <View style={styles.dialChips}>
                    {LEVELS.map((lvl) => {
                      const active = current === lvl;
                      const looser = current !== undefined && RANK[lvl] < RANK[current];
                      return (
                        <Pressable
                          key={lvl}
                          style={[styles.chip, active && styles.chipActive, looser && styles.chipLocked]}
                          disabled={cmd.busy || active || looser}
                          onPress={() => void tighten(kind, lvl)}
                          accessibilityRole="button"
                          accessibilityLabel={`${label}: set to ${lvl}`}
                        >
                          <Text style={[styles.chipText, active && styles.chipTextActive, looser && styles.chipTextLocked]}>
                            {lvl}{looser ? ' 🔒' : ''}
                          </Text>
                        </Pressable>
                      );
                    })}
                  </View>
                  {current === undefined && <Text style={styles.dialDefault}>policy default</Text>}
                </View>
              );
            })}
          </Card>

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
            <Text style={styles.meta}>Where happy customers land (your Google or Yelp review URL). When set, a paid invoice triggers a thank-you text with this link — the assistant handles it, the dial above governs it.</Text>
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
          </Card>
        </>
      )}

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
  propHead: { flexDirection: 'row', alignItems: 'flex-start', gap: Spacing.sm, marginBottom: Spacing.xs },
  propTitle: { flex: 1, fontSize: FontSizes.base, fontWeight: '800', color: Colors.ink },
  rationale: { fontSize: FontSizes.sm, color: Colors.slate, lineHeight: 19, marginBottom: Spacing.sm },
  trailRow: { flexDirection: 'row', alignItems: 'center', gap: Spacing.sm, paddingVertical: Spacing.sm, paddingHorizontal: Spacing.xs },
  rowBorder: { borderBottomWidth: 1, borderBottomColor: Colors.line },
  trailTitle: { fontSize: FontSizes.sm, fontWeight: '700', color: Colors.ink },
  meta: { fontSize: FontSizes.xs, color: Colors.slate, marginTop: 1, marginBottom: Spacing.xs },
  subhead: { fontSize: FontSizes.sm, fontWeight: '800', color: Colors.ink },
  splitRow: { flexDirection: 'row', gap: Spacing.xs, marginTop: Spacing.xs },
  dialRow: { marginTop: Spacing.md },
  dialLabel: { fontSize: FontSizes.sm, fontWeight: '800', color: Colors.ink, marginBottom: Spacing.xs },
  dialChips: { flexDirection: 'row', gap: Spacing.xs },
  chip: { borderRadius: 999, borderWidth: 1, borderColor: Colors.line, paddingHorizontal: 14, paddingVertical: 6, backgroundColor: Colors.paper },
  chipActive: { backgroundColor: Colors.navy, borderColor: Colors.navy },
  chipLocked: { opacity: 0.45 },
  chipText: { fontSize: FontSizes.xs, fontWeight: '800', color: Colors.slate },
  chipTextActive: { color: Colors.white },
  chipTextLocked: { color: Colors.gray },
  dialDefault: { fontSize: 10, color: Colors.gray, marginTop: 3 },
});

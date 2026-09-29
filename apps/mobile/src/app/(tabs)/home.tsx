import { useRouter } from 'expo-router';
import React, { useEffect, useState } from 'react';
import { ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';

import { useCommand, useSelect } from '@/lib/data';
import { notify } from '@/lib/notice';
import { useSession, useSessionStore } from '@/lib/session-context';
import { fmtCents, parseCents } from '@/lib/money';
import type { BusinessPulse } from '@field-os/client';
import { agentStyles, describeAction, TRUST_TONE, type ProposalListRow } from '@/components/agent-shared';
import { Colors, FontSizes, Spacing } from '@/lib/theme';
import { Badge, Button, Card, Empty, SectionLabel } from '@/lib/ui';
import { t } from '@/lib/i18n';
import { JobCard } from './jobs';
import type { BoardRow } from './jobs';

interface InboxRow { new_count: number; open_count: number; converted_30d: number }

export default function HomeScreen() {
  const session = useSession();
  const store = useSessionStore();
  const router = useRouter();
  const a = session.actor;
  const isTech = a?.role === 'technician';
  const isStaff = a?.role === 'owner' || a?.role === 'dispatcher';
  const inbox = useSelect<InboxRow>('lead_inbox');
  const box = inbox.rows[0];
  // Detector output, surfaced (0002 detectors flip these statuses daily).
  const overdue = useSelect<{ id: string }>('invoice', 'select=id&status=eq.overdue');
  const openQuotes = useSelect<{ id: string }>('estimate', 'select=id&status=eq.sent');
  // docs/19 #15: "trust is built by visibility, not by the tab existing" --
  // the same rows the Agent tab lists, teased here so an owner sees what the
  // assistant already did (and what's waiting on them) without a tap.
  const PROP_SELECT = 'select=id,trust,status,rationale,action,created_at';
  const autoActions = useSelect<ProposalListRow>('proposal', `${PROP_SELECT}&status=eq.executed&trust=eq.auto&order=created_at.desc&limit=3`);
  const pendingDrafts = useSelect<ProposalListRow>('proposal', `${PROP_SELECT}&status=eq.pending&order=created_at.desc&limit=3`);
  // The technician's day: today's (and dateless in-flight) jobs where they're on the visit.
  const board = useSelect<BoardRow>('job_with_assignees', 'select=*&order=date.asc.nullsfirst');
  // A tiny key-numbers band for owner/dispatcher -- same metrics.pulse
  // command Money uses in full; here just cash-on-hand + pipeline, no
  // crew-utilization figure (that data doesn't exist server-side yet).
  const [pulse, setPulse] = useState<BusinessPulse | null>(null);
  useEffect(() => {
    if (isTech || session.status !== 'signed_in') return;
    let on = true;
    store.client().command('metrics.pulse', {}).then((p) => { if (on) setPulse(p); }).catch(() => {});
    return () => { on = false; };
  }, [store, session.status, isTech]);
  // Getting-started signals (one cheap existence probe each).
  const anyTeam = useSelect<{ id: string }>('app_user', 'select=id&role=neq.owner&limit=1');
  const anyCustomer = useSelect<{ id: string }>('customer', 'select=id&limit=1');
  const anyLead = useSelect<{ id: string }>('lead', 'select=id&limit=1');
  const anyQuote = useSelect<{ id: string }>('estimate', 'select=id&limit=1');
  const anyInvoice = useSelect<{ id: string }>('invoice', 'select=id&limit=1');
  // docs/19 S12: both now matter — 0020/0023 bill sales tax off this rate,
  // and payouts (#7) pay out on hourly_rate_cents — so an owner who never
  // opens Settings/Team silently ships $0 tax and $0 wages.
  const taxSettings = useSelect<{ tax_rate_bps: number }>('business_settings', 'select=tax_rate_bps');
  const anyRate = useSelect<{ id: string }>('app_user', 'select=id&hourly_rate_cents=gt.0&limit=1');
  const [seeding, setSeeding] = useState(false);
  // Earned-wage cash-out (docs/19 #7) — a tech's own "your pay" card.
  const cmd = useCommand();
  const [payoutAvail, setPayoutAvail] = useState<{ earnedCents: number; paidOutCents: number; availableCents: number } | null>(null);
  const [cashingOut, setCashingOut] = useState(false);
  const [cashAmount, setCashAmount] = useState('');
  const payoutHistory = useSelect<{ id: string; amount_cents: string | number; status: string; created_at: string }>(
    'payout', isTech ? 'select=id,amount_cents,status,created_at&order=created_at.desc&limit=10' : 'select=id&limit=0',
  );
  const loadPayoutAvail = React.useCallback(() => {
    if (!isTech || session.status !== 'signed_in') return;
    store.client().command('payout.availability', {}).then((p) => setPayoutAvail(p)).catch(() => {});
  }, [store, session.status, isTech]);
  useEffect(loadPayoutAvail, [loadPayoutAvail]);

  async function requestCashOut() {
    const cents = cashAmount.trim() ? parseCents(cashAmount) : payoutAvail?.availableCents ?? null;
    if (!cents || cents <= 0) return;
    const ok = await cmd.run('payout.request', { amountCents: cents });
    if (ok) {
      setCashingOut(false);
      setCashAmount('');
      notify(t('home.cashOutRequested', { amount: (cents / 100).toFixed(2) }));
      loadPayoutAvail();
      payoutHistory.refresh();
    }
  }

  const today = new Date().toISOString().slice(0, 10);
  const myJobs = board.rows.filter(
    (j) =>
      j.assignees.some((x) => x.user_id === a?.actorId) &&
      j.status !== 'invoiced' && j.status !== 'paid' &&
      (j.date === today || j.date === null || j.status === 'en_route' || j.status === 'in_progress'),
  );
  // Home IS Today now (nav simplification, Sep 24: two "what's happening
  // now?" screens merged) — everyone sees their day, empty state included.
  const showMyDay = true;

  async function signOut() {
    await store.signOut();
    router.replace('/sign-in');
  }

  // First-run: a blank shop can load a worked example instead of staring at
  // empty screens. Server-side guard (tenant.seedExamples) refuses once any
  // real customer exists, so this can never pollute a live book.
  async function addExamples() {
    setSeeding(true);
    try {
      await store.client().command('tenant.seedExamples', {});
      anyCustomer.refresh(); anyLead.refresh(); inbox.refresh(); board.refresh();
    } catch {
      // refused (already has data) or offline — either way the card just stays.
    } finally {
      setSeeding(false);
    }
  }

  return (
    <ScrollView contentContainerStyle={styles.screen}>
      <Text style={styles.hello}>{a ? t('home.hi', { name: a.name.split(' ')[0] }) : t('home.welcome')}</Text>
      {a && <Text style={styles.meta}>{a.tenantName} · {a.role}</Text>}

      {pulse && !isTech && (
        <View style={styles.keyRow}>
          <KeyStat
            label="Collected, 30 days"
            value={fmtCents(pulse.payments.collected30dCents)}
            sub={`${fmtCents(pulse.payments.outstandingCents)} still owed to you`}
          />
          <KeyStat
            label="Revenue pipeline"
            value={fmtCents(pulse.jobs.bookedNext28dCents + pulse.jobs.uninvoicedCents)}
            sub={`${fmtCents(pulse.jobs.bookedNext28dCents)} booked · ${fmtCents(pulse.jobs.uninvoicedCents)} to invoice`}
          />
        </View>
      )}

      {showMyDay && (
        <>
          <SectionLabel>{t('home.myDay', { n: myJobs.length, s: myJobs.length === 1 ? '' : 's' })}</SectionLabel>
          {myJobs.length === 0 ? (
            <Empty message={board.loading ? t('home.loadingDay') : t('home.nothingToday')} />
          ) : (
            myJobs.map((job) => <JobCard key={job.id} job={job} onPress={() => router.push(`/job/${job.id}`)} />)
          )}
        </>
      )}

      {isTech && payoutAvail && (
        <>
          <SectionLabel>{t('home.yourPay')}</SectionLabel>
          <Card>
            {cmd.error ? <Text style={[styles.stat, { color: Colors.danger }]}>{cmd.error}</Text> : null}
            <View style={styles.keyRow}>
              <KeyStat label={t('home.earned')} value={fmtCents(payoutAvail.earnedCents)} sub={t('home.earnedSub')} />
              <KeyStat label={t('home.availableToCashOut')} value={fmtCents(payoutAvail.availableCents)} sub={t('home.alreadyPaidOut', { amount: fmtCents(payoutAvail.paidOutCents) })} />
            </View>
            {payoutAvail.availableCents > 0 && !cashingOut && (
              <Button label={t('home.cashOut')} onPress={() => setCashingOut(true)} />
            )}
            {cashingOut && (
              <>
                <TextInput
                  style={styles.cashInput}
                  value={cashAmount}
                  onChangeText={setCashAmount}
                  keyboardType="decimal-pad"
                  placeholder={t('home.cashOutPlaceholder', { amount: `$${(payoutAvail.availableCents / 100).toFixed(2)}` })}
                  placeholderTextColor={Colors.gray}
                  accessibilityLabel={t('home.cashOutAmountA11y')}
                />
                <Button label={cmd.busy ? t('home.sending') : t('home.requestCashOut')} onPress={() => void requestCashOut()} disabled={cmd.busy} />
                <Button label={t('home.neverMind')} variant="ghost" onPress={() => { setCashingOut(false); setCashAmount(''); cmd.clearError(); }} />
              </>
            )}
            {payoutHistory.rows.length > 0 && (
              <>
                <Text style={[styles.agentGroupLabel, { marginTop: Spacing.md }]}>{t('home.recentRequests')}</Text>
                {payoutHistory.rows.map((p) => (
                  <Text key={p.id} style={styles.meta}>
                    {fmtCents(p.amount_cents)} · {p.status} · {new Date(p.created_at).toLocaleDateString()}
                  </Text>
                ))}
              </>
            )}
          </Card>
        </>
      )}

      {isStaff && (autoActions.rows.length > 0 || pendingDrafts.rows.length > 0) && (
        <>
          <SectionLabel>Agent</SectionLabel>
          <Card>
            {pendingDrafts.rows.length > 0 && (
              <View style={autoActions.rows.length > 0 ? styles.agentGroup : undefined}>
                <Text style={styles.agentGroupLabel}>
                  {pendingDrafts.rows.length} waiting on you
                </Text>
                {pendingDrafts.rows.map((p) => (
                  <View key={p.id} style={agentStyles.propHead}>
                    <Text style={agentStyles.propTitle} numberOfLines={1}>{describeAction(p.action)}</Text>
                    <Badge label={p.trust} tone={TRUST_TONE[p.trust]} />
                  </View>
                ))}
              </View>
            )}
            {autoActions.rows.length > 0 && (
              <View>
                <Text style={styles.agentGroupLabel}>Handled automatically</Text>
                {autoActions.rows.map((p) => (
                  <Text key={p.id} style={agentStyles.meta} numberOfLines={2}>
                    {describeAction(p.action)} — {p.rationale}
                  </Text>
                ))}
              </View>
            )}
            <Button label="Open Agent" variant="secondary" onPress={() => router.push('/(tabs)/agent')} />
          </Card>
        </>
      )}

      {a?.role === 'owner' && !anyCustomer.loading && anyCustomer.rows.length === 0 && (
        <>
          <SectionLabel>New here?</SectionLabel>
          <Card>
            <Text style={styles.seedText}>
              Load a worked example: 3 customers, a starter price book, a lead the assistant will draft a quote for, and tomorrow's first job. Poke around, then delete or build on it.
            </Text>
            <Button label={seeding ? 'Adding…' : 'Add example data'} onPress={addExamples} disabled={seeding} />
          </Card>
        </>
      )}

      {!isTech && (() => {
        const stepsLoaded = !anyTeam.loading && !anyLead.loading && !anyQuote.loading && !anyInvoice.loading
          && !taxSettings.loading && !anyRate.loading;
        const steps = [
          { done: anyTeam.rows.length > 0, label: 'Add your first teammate', go: () => router.push('/team') },
          { done: (taxSettings.rows[0]?.tax_rate_bps ?? 0) > 0, label: 'Set your sales-tax rate', go: () => router.push('/more') },
          { done: anyRate.rows.length > 0, label: "Set a teammate's hourly rate", go: () => router.push('/team') },
          { done: anyLead.rows.length > 0, label: 'Capture your first lead', go: () => router.push('/inbox') },
          { done: anyQuote.rows.length > 0, label: 'Send your first quote', go: () => router.push('/(tabs)/customers') },
          { done: anyInvoice.rows.length > 0, label: 'Put an invoice on the books', go: () => router.push('/(tabs)/jobs') },
        ];
        const remaining = steps.filter((s) => !s.done);
        if (!stepsLoaded || remaining.length === 0 || a?.role !== 'owner') return null;
        return (
          <>
            <SectionLabel>{`Getting started · ${steps.length - remaining.length}/${steps.length}`}</SectionLabel>
            <Card>
              {steps.map((s) => (
                <Text
                  key={s.label}
                  style={[styles.step, s.done && styles.stepDone]}
                  onPress={() => !s.done && s.go()}
                  accessibilityRole={s.done ? 'text' : 'button'}
                >
                  {s.done ? '✓' : '○'}  {s.label}{s.done ? '' : '  ›'}
                </Text>
              ))}
            </Card>
          </>
        );
      })()}

      {!isTech && (<>
      <SectionLabel>Needs attention</SectionLabel>
      <Card>
        {box ? (
          <Text style={styles.stat}>
            <Text style={styles.statNum}>{Number(box.new_count)}</Text> new lead{Number(box.new_count) === 1 ? '' : 's'} waiting ·{' '}
            {Number(box.open_count)} open · {Number(box.converted_30d)} converted in 30 days
          </Text>
        ) : (
          <Text style={styles.stat}>{inbox.loading ? 'Loading your day…' : 'No lead activity yet.'}</Text>
        )}
        <Button label="Open Inbox" variant="secondary" onPress={() => router.push('/inbox')} />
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
      </>)}

      <SectionLabel>{t('home.account')}</SectionLabel>
      <Card>
        {a && (
          <Text style={styles.meta}>
            {t('home.crewPay', {
              split: ({ hours: t('home.splitHours'), equal: t('home.splitEqual'), role: t('home.splitRole') } as Record<string, string>)[a.settings.commission_split] ?? a.settings.commission_split,
              closeRule: a.settings.any_member_can_close ? t('home.closeAnyone') : t('home.closeLeadOnly'),
            })}
          </Text>
        )}
        <Button label={t('home.signOut')} variant="ghost" onPress={signOut} />
      </Card>
    </ScrollView>
  );
}

function KeyStat({ label, value, sub }: { label: string; value: string; sub: string }) {
  return (
    <View style={{ flex: 1 }}>
      <Text style={styles.keyLabel}>{label}</Text>
      <Text style={styles.keyValue}>{value}</Text>
      <Text style={styles.keySub}>{sub}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  agentGroup: { marginBottom: Spacing.sm, paddingBottom: Spacing.sm, borderBottomWidth: 1, borderBottomColor: Colors.line },
  agentGroupLabel: { fontSize: FontSizes.xs, fontWeight: '800', color: Colors.slate, marginBottom: Spacing.xs },
  seedText: {
    fontSize: FontSizes.sm,
    color: Colors.slate,
    marginBottom: Spacing.md,
    lineHeight: 19,
  },
  screen: { padding: Spacing.lg },
  keyRow: { flexDirection: 'row', gap: Spacing.sm, marginBottom: Spacing.md },
  keyLabel: { fontSize: FontSizes.xs, fontWeight: '700', color: Colors.slate },
  keyValue: { fontSize: FontSizes.xl, fontWeight: '900', color: Colors.ink, marginTop: 2 },
  keySub: { fontSize: 10, color: Colors.gray, marginTop: 1 },
  hello: { fontSize: FontSizes.xxl, fontWeight: '900', color: Colors.ink },
  meta: { fontSize: FontSizes.sm, color: Colors.slate, marginTop: 2, marginBottom: Spacing.sm },
  stat: { fontSize: FontSizes.sm, color: Colors.ink, marginBottom: Spacing.sm },
  statNum: { fontWeight: '900', fontSize: FontSizes.lg, color: Colors.accent },
  step: { fontSize: FontSizes.sm, fontWeight: '700', color: Colors.ink, paddingVertical: 6 },
  cashInput: {
    borderWidth: 1, borderColor: Colors.line, borderRadius: 10, backgroundColor: Colors.white,
    paddingHorizontal: Spacing.md, paddingVertical: Spacing.sm, fontSize: FontSizes.sm, color: Colors.ink, marginBottom: Spacing.sm,
  },
  stepDone: { color: Colors.gray, textDecorationLine: 'line-through', fontWeight: '600' },
});

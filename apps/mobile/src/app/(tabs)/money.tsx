/** Money — every invoice on the books, grouped by where it stands. The spine
 * ends at "sent" (payments return later), so this is the collect-later list. */
import { useRouter } from 'expo-router';
import React, { useEffect, useState } from 'react';
import { Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native';

import { fmtDay } from '@/lib/dates';
import { useCommand, useSelect } from '@/lib/data';
import { useSession, useSessionStore } from '@/lib/session-context';
import { fmtCents } from '@/lib/money';
import { notify } from '@/lib/notice';
import type { BusinessPulse } from '@field-os/client';
import { Colors, FontSizes, Spacing } from '@/lib/theme';
import { Badge, Button, Card, Empty, ErrorNote, Loading, SectionLabel } from '@/lib/ui';

interface InvListRow {
  id: string;
  customer_id: string;
  title: string;
  status: 'draft' | 'sent' | 'paid' | 'overdue' | 'void' | 'refunded';
  amount_cents: string | number;
  due_on: string | null;
}

const GROUPS: { key: InvListRow['status'][]; label: string; tone: 'danger' | 'warning' | 'info' | 'success' }[] = [
  { key: ['overdue'], label: 'Overdue', tone: 'danger' },
  { key: ['sent'], label: 'Awaiting payment', tone: 'warning' },
  { key: ['draft'], label: 'Drafts', tone: 'info' },
  { key: ['paid'], label: 'Paid', tone: 'success' },
];

interface BalanceRow { account: string; balance_cents: string | number }
interface PendingPayoutRow { id: string; technician_id: string; amount_cents: string | number; created_at: string }

type ExportPeriod = 'last_month' | 'this_month' | 'this_year' | 'all';
const EXPORT_PERIODS: { key: ExportPeriod; label: string }[] = [
  { key: 'last_month', label: 'Last month' },
  { key: 'this_month', label: 'This month' },
  { key: 'this_year', label: 'This year' },
  { key: 'all', label: 'Everything' },
];
/** Calendar bounds (local dates, inclusive) for the accountant export. */
function periodRange(p: ExportPeriod, now = new Date()): { from?: string; to?: string } {
  const d = (y: number, m: number, day: number) => {
    const x = new Date(y, m, day);
    return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`;
  };
  const y = now.getFullYear(); const m = now.getMonth();
  if (p === 'last_month') return { from: d(y, m - 1, 1), to: d(y, m, 0) };
  if (p === 'this_month') return { from: d(y, m, 1), to: d(y, m, now.getDate()) };
  if (p === 'this_year') return { from: d(y, 0, 1), to: d(y, m, now.getDate()) };
  return {};
}

export default function MoneyScreen() {
  const invoices = useSelect<InvListRow>('invoice', 'select=id,customer_id,title,status,amount_cents,due_on&order=due_on.asc.nullslast');
  const store = useSessionStore();
  const session = useSession();
  const [exporting, setExporting] = useState(false);
  // The books, handed to the accountant: QBO journal CSV (web download).
  async function exportBooks(period: ExportPeriod) {
    setExporting(true);
    try {
      const out = await store.client().command('ledger.exportJournal', periodRange(period));
      if (typeof document !== 'undefined') {
        const a = document.createElement('a');
        a.href = 'data:text/csv;charset=utf-8,' + encodeURIComponent(out.csv);
        a.download = out.filename;
        a.click();
      }
      notify(`${out.events} journal entr${out.events === 1 ? 'y' : 'ies'} exported — import it in QuickBooks (or hand the file to your accountant).`);
    } catch {
      notify('Export failed — try again in a moment.');
    } finally {
      setExporting(false);
    }
  }
  // The Business Pulse — customers, jobs, payments in one glance, computed
  // server-side from the trail and the ledger (metrics.pulse).
  const [pulse, setPulse] = useState<BusinessPulse | null>(null);
  const { status: sessionStatus } = useSession();
  useEffect(() => {
    if (sessionStatus !== 'signed_in') return; // same hydration gate as useSelect
    let on = true;
    store.client().command('metrics.pulse', {}).then((p) => { if (on) setPulse(p); }).catch(() => {});
    return () => { on = false; };
  }, [store, sessionStatus]);
  // The BOOKS, not a client-side sum (rule 3): balances is the ledger view.
  const balances = useSelect<BalanceRow>('balances', 'select=account,balance_cents');
  const cmd = useCommand();
  const router = useRouter();
  const receivables = balances.rows.find((b) => b.account === 'business:receivables');
  const revenue = balances.rows.find((b) => b.account === 'business:revenue');
  // Earned-wage cash-out (docs/19 #7): the owner/dispatcher's approve queue.
  // RLS opens payout to office staff tenant-wide (only technicians are
  // scoped to their own rows), so a plain select works here.
  const isOwner = session.actor?.role === 'owner';
  const pendingPayouts = useSelect<PendingPayoutRow>(
    'payout', 'status=eq.requested&select=id,technician_id,amount_cents,created_at&order=created_at.asc',
  );
  const team = useSelect<{ id: string; name: string }>('app_user', 'select=id,name');
  const techName = (id: string) => team.rows.find((u) => u.id === id)?.name?.split(' ')[0] ?? 'A technician';
  async function approvePayout(payoutId: string) {
    const ok = await cmd.run('payout.approve', { payoutId });
    if (ok) { notify('Approved — settled on the mock rail; the tech sees it as paid.'); pendingPayouts.refresh(); }
  }
  // Sales tax (docs/19 #1): collected on behalf of the state, never the
  // business's own money — a liability, so it's posted the same way revenue
  // is (negative on the way in), flipped here to read as "you owe this".
  const salesTaxPayable = balances.rows.find((b) => b.account === 'business:sales_tax_payable');
  const salesTaxOwedCents = -Number(salesTaxPayable?.balance_cents ?? 0);

  // The business's books are the office's, not the crew's (docs/17 P0-7). The tab is already hidden
  // for techs; this closes the direct link. (Row-level policies are Fable's — HANDOFF.)
  if (session.actor?.role === 'technician') {
    return (
      <ScrollView contentContainerStyle={styles.screen}>
        <Empty message="Money is for the office. Your hours and jobs are under Today and My hours." />
      </ScrollView>
    );
  }

  return (
    <ScrollView
      contentContainerStyle={styles.screen}
      refreshControl={<RefreshControl refreshing={invoices.loading} onRefresh={invoices.refresh} tintColor={Colors.navy} />}
    >
      {cmd.error ? <ErrorNote message={cmd.error} onRetry={cmd.clearError} /> : null}
      {invoices.error ? <ErrorNote message={invoices.error} onRetry={invoices.refresh} /> : null}

      {pulse && (
        <>
          <SectionLabel>Business pulse · 30 days</SectionLabel>
          <Card>
            <View style={styles.pulseRow}>
              <PulseStat label="Customers" value={String(pulse.customers.total)} sub={`+${pulse.customers.new30d} new · ${pulse.customers.active90d} active`} />
              <PulseStat label="Repeat" value={pulse.customers.repeatPct === null ? '—' : `${pulse.customers.repeatPct}%`} sub="come back" />
              <PulseStat label="Jobs done" value={String(pulse.jobs.completed30d)} sub={`${pulse.jobs.booked30d} booked · ${pulse.jobs.scheduledNext7d} next 7d`} />
            </View>
            <View style={[styles.pulseRow, { marginTop: Spacing.md }]}>
              <PulseStat label="Collected" value={fmtCents(pulse.payments.collected30dCents)} sub="last 30 days" />
              <PulseStat
                label="Overdue"
                value={fmtCents(pulse.payments.overdueCents)}
                sub={`${pulse.payments.overdueCount} invoice${pulse.payments.overdueCount === 1 ? '' : 's'}`}
                tone={pulse.payments.overdueCents > 0 ? 'danger' : undefined}
              />
              <PulseStat
                label="Not invoiced"
                value={fmtCents(pulse.jobs.uninvoicedCents)}
                sub={`${pulse.jobs.uninvoicedCount} finished job${pulse.jobs.uninvoicedCount === 1 ? '' : 's'}`}
                tone={pulse.jobs.uninvoicedCents > 0 ? 'warning' : undefined}
              />
            </View>
            <View style={[styles.pulseRow, { marginTop: Spacing.md }]}>
              <PulseStat label="Booked ahead" value={fmtCents(pulse.jobs.bookedNext28dCents)} sub="on the calendar · next 28d" />
              <PulseStat
                label="Done by the assistant"
                value={pulse.automation.agentSharePct30d === null ? '—' : `${pulse.automation.agentSharePct30d}%`}
                sub={`of ${pulse.automation.actions30d} action${pulse.automation.actions30d === 1 ? '' : 's'}`}
              />
            </View>
            {pulse.payments.failed30d > 0 && (
              <Text style={styles.pulseWarn}>{pulse.payments.failed30d} payment attempt{pulse.payments.failed30d === 1 ? '' : 's'} failed this month — retry texts are drafted in Assistant.</Text>
            )}
          </Card>
        </>
      )}

      {(receivables || revenue) && (
        <Card>
          <View style={styles.balanceRow}>
            <View style={{ flex: 1 }}>
              <Text style={styles.balanceLabel}>Owed to you</Text>
              <Text style={styles.balanceAmt}>{fmtCents(receivables?.balance_cents ?? 0)}</Text>
            </View>
            <View style={{ flex: 1 }}>
              <Text style={styles.balanceLabel}>Billed all-time</Text>
              <Text style={styles.balanceAmt}>{fmtCents(-Number(revenue?.balance_cents ?? 0))}</Text>
            </View>
            {salesTaxOwedCents !== 0 && (
              <View style={{ flex: 1 }}>
                <Text style={styles.balanceLabel}>Sales tax owed</Text>
                <Text style={styles.balanceAmt}>{fmtCents(salesTaxOwedCents)}</Text>
              </View>
            )}
          </View>
          <Text style={styles.balanceNote}>Straight from your books — every dollar recorded at the moment it moved, nothing estimated.</Text>
          {salesTaxOwedCents !== 0 && (
            <Text style={styles.balanceNote}>Sales tax is collected on the state's behalf, not yours — set aside {fmtCents(salesTaxOwedCents)} for your next filing.</Text>
          )}
          {session.actor?.role === 'owner' && (
            <View style={{ marginTop: Spacing.sm }}>
              <Text style={styles.balanceNote}>Export for your accountant — QuickBooks journal CSV:</Text>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.xs }}>
                {EXPORT_PERIODS.map((p) => (
                  <Button key={p.key} label={exporting ? 'Exporting…' : p.label} variant="ghost" onPress={() => void exportBooks(p.key)} disabled={exporting} />
                ))}
              </View>
            </View>
          )}
        </Card>
      )}

      {pendingPayouts.rows.length > 0 && (
        <>
          <SectionLabel>{`Cash-out requests · ${pendingPayouts.rows.length}`}</SectionLabel>
          <Card style={{ paddingVertical: Spacing.xs }}>
            {pendingPayouts.rows.map((p, i) => (
              <View key={p.id} style={[styles.row, i < pendingPayouts.rows.length - 1 && styles.rowBorder]}>
                <View style={{ flex: 1 }}>
                  <Text style={styles.title}>{techName(p.technician_id)}'s earned pay</Text>
                  <Text style={styles.meta}>Requested {fmtDay(p.created_at.slice(0, 10))}</Text>
                </View>
                <Text style={styles.amount}>{fmtCents(p.amount_cents)}</Text>
                {isOwner ? (
                  <Button label={cmd.busy ? 'Working…' : 'Approve'} onPress={() => void approvePayout(p.id)} disabled={cmd.busy} />
                ) : (
                  <Badge label="needs owner" tone="warning" />
                )}
              </View>
            ))}
          </Card>
        </>
      )}

      {invoices.loading && invoices.rows.length === 0 ? (
        <Loading label="Loading invoices…" />
      ) : invoices.rows.length === 0 ? (
        <Empty message="No invoices yet — close a job and draft one from it." />
      ) : (
        GROUPS.map(({ key, label, tone }) => {
          const rows = invoices.rows.filter((i) => key.includes(i.status));
          if (rows.length === 0) return null;
          return (
            <View key={label}>
              <SectionLabel>{`${label} · ${rows.length}`}</SectionLabel>
              <Card style={{ paddingVertical: Spacing.xs }}>
                {rows.map((inv, i) => (
                  <Pressable
                    key={inv.id}
                    style={[styles.row, i < rows.length - 1 && styles.rowBorder]}
                    onPress={() => router.push(`/invoice/${inv.id}`)}
                    accessibilityRole="button"
                    accessibilityLabel={`Open invoice ${inv.title}`}
                  >
                    <View style={{ flex: 1 }}>
                      <Text style={styles.title}>{inv.title}</Text>
                      <Text style={styles.meta}>{inv.status === 'paid' ? 'Paid' : inv.status === 'void' ? 'Cancelled' : inv.status === 'refunded' ? 'Refunded' : inv.due_on ? `Due ${fmtDay(inv.due_on)}` : 'No due date yet'}</Text>
                    </View>
                    <Text style={styles.amount}>{fmtCents(inv.amount_cents)}</Text>
                    <Badge label={inv.status} tone={tone} />
                  </Pressable>
                ))}
              </Card>
            </View>
          );
        })
      )}
    </ScrollView>
  );
}

function PulseStat({ label, value, sub, tone }: { label: string; value: string; sub: string; tone?: 'danger' | 'warning' }) {
  const color = tone === 'danger' ? Colors.danger : tone === 'warning' ? Colors.warning : Colors.ink;
  return (
    <View style={{ flex: 1 }}>
      <Text style={styles.pulseLabel}>{label}</Text>
      <Text style={[styles.pulseValue, { color }]}>{value}</Text>
      <Text style={styles.pulseSub}>{sub}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  pulseRow: { flexDirection: 'row', gap: Spacing.sm },
  pulseLabel: { fontSize: FontSizes.xs, fontWeight: '700', color: Colors.slate },
  pulseValue: { fontSize: FontSizes.lg, fontWeight: '800', marginTop: 2 },
  pulseSub: { fontSize: 10, color: Colors.gray, marginTop: 1 },
  pulseWarn: { fontSize: FontSizes.xs, color: Colors.danger, marginTop: Spacing.md, lineHeight: 16 },
  screen: { padding: Spacing.lg, paddingBottom: Spacing.xxxl },
  row: { flexDirection: 'row', alignItems: 'center', gap: Spacing.sm, paddingVertical: Spacing.sm, paddingHorizontal: Spacing.xs },
  rowBorder: { borderBottomWidth: 1, borderBottomColor: Colors.line },
  title: { fontSize: FontSizes.sm, fontWeight: '800', color: Colors.ink },
  meta: { fontSize: FontSizes.xs, color: Colors.slate, marginTop: 1 },
  amount: { fontSize: FontSizes.sm, fontWeight: '900', color: Colors.ink },
  balanceRow: { flexDirection: 'row', gap: Spacing.md },
  balanceLabel: { fontSize: FontSizes.xs, fontWeight: '800', color: Colors.slate, textTransform: 'uppercase', letterSpacing: 0.5 },
  balanceAmt: { fontSize: FontSizes.xl, fontWeight: '900', color: Colors.accent, marginTop: 2 },
  balanceNote: { fontSize: FontSizes.xs, color: Colors.gray, marginTop: Spacing.sm },
});

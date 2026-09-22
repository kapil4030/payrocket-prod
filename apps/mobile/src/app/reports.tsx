/**
 * Reports — docs/15 P1.8 ("the effort-audit targets are logged but not
 * visible"). Four of the prototype's six report screens, computed client-side
 * from tables already RLS-selectable (no new backend): revenue by month,
 * quote win rate, the lead funnel, and receivables aging. Tech performance
 * and crew utilization need per-job costing aggregated across a period —
 * logged in HANDOFF as a backend view request rather than an N+1 read loop
 * bolted onto this screen.
 */
import React from 'react';

import { ScrollView, StyleSheet, Text, View } from 'react-native';

import { useSelect } from '@/lib/data';
import { fmtCents } from '@/lib/money';
import { Colors, FontSizes, Spacing, Radius } from '@/lib/theme';
import { Card, Empty, ErrorNote, Loading, SectionLabel } from '@/lib/ui';

interface InvoiceReportRow { id: string; status: string; amount_cents: string | number; due_on: string | null; paid_at: string | null }
interface EstimateReportRow { id: string; status: string; created_at: string }
interface LeadReportRow { id: string; status: string; created_at: string }

function monthKey(iso: string): string {
  const d = new Date(iso);
  return d.toLocaleDateString(undefined, { month: 'short', year: '2-digit' });
}

function daysPastDue(dueOn: string): number {
  const due = new Date(`${dueOn}T00:00:00`);
  const today = new Date(new Date().toISOString().slice(0, 10) + 'T00:00:00');
  return Math.floor((today.getTime() - due.getTime()) / 86_400_000);
}

const LEAD_STATUSES = ['new', 'contacted', 'converted', 'archived'] as const;
const AGING_BUCKETS = ['Not yet due', '1–30 days', '31–60 days', '61–90 days', '90+ days'] as const;

function bucketFor(days: number): (typeof AGING_BUCKETS)[number] {
  if (days <= 0) return 'Not yet due';
  if (days <= 30) return '1–30 days';
  if (days <= 60) return '31–60 days';
  if (days <= 90) return '61–90 days';
  return '90+ days';
}

export default function ReportsScreen() {
  const invoices = useSelect<InvoiceReportRow>('invoice', 'select=id,status,amount_cents,due_on,paid_at&order=due_on');
  const estimates = useSelect<EstimateReportRow>('estimate', 'select=id,status,created_at&order=created_at');
  const leads = useSelect<LeadReportRow>('lead', 'select=id,status,created_at&order=created_at');

  const loading = invoices.loading || estimates.loading || leads.loading;

  // Revenue by month — last 6 calendar months that have a paid invoice.
  const revenueByMonth = new Map<string, number>();
  for (const inv of invoices.rows) {
    if (inv.status !== 'paid' || !inv.paid_at) continue;
    const key = monthKey(inv.paid_at);
    revenueByMonth.set(key, (revenueByMonth.get(key) ?? 0) + Number(inv.amount_cents));
  }
  const revenueRows = [...revenueByMonth.entries()].slice(-6);
  const revenueMax = Math.max(1, ...revenueRows.map(([, c]) => c));

  // Win rate — decided quotes only (draft/sent still pending, not a loss).
  const decided = estimates.rows.filter((e) => ['approved', 'declined', 'expired'].includes(e.status));
  const won = decided.filter((e) => e.status === 'approved').length;
  const winRate = decided.length > 0 ? Math.round((won / decided.length) * 100) : null;

  // Lead funnel.
  const funnelCounts = LEAD_STATUSES.map((s) => ({ status: s, count: leads.rows.filter((l) => l.status === s).length }));
  const funnelMax = Math.max(1, ...funnelCounts.map((f) => f.count));

  // Receivables aging — open invoices only.
  const openInvoices = invoices.rows.filter((i) => (i.status === 'sent' || i.status === 'overdue') && i.due_on);
  const agingBuckets = AGING_BUCKETS.map((b) => ({
    bucket: b,
    cents: openInvoices.filter((i) => bucketFor(daysPastDue(i.due_on!)) === b).reduce((sum, i) => sum + Number(i.amount_cents), 0),
  })).filter((b) => b.cents > 0);
  const totalReceivable = openInvoices.reduce((sum, i) => sum + Number(i.amount_cents), 0);

  if (loading && invoices.rows.length === 0 && estimates.rows.length === 0 && leads.rows.length === 0) {
    return <Loading label="Loading reports…" />;
  }

  return (
    <ScrollView contentContainerStyle={styles.screen}>
      {invoices.error ? <ErrorNote message={invoices.error} onRetry={invoices.refresh} /> : null}
      {estimates.error ? <ErrorNote message={estimates.error} onRetry={estimates.refresh} /> : null}
      {leads.error ? <ErrorNote message={leads.error} onRetry={leads.refresh} /> : null}

      <SectionLabel>Revenue by month</SectionLabel>
      {revenueRows.length === 0 ? (
        <Empty message="No collected revenue yet." />
      ) : (
        <Card>
          {revenueRows.map(([label, cents]) => (
            <View key={label} style={styles.barRow}>
              <Text style={styles.barLabel}>{label}</Text>
              <View style={styles.barTrack}>
                <View style={[styles.barFill, { width: `${Math.max(4, (cents / revenueMax) * 100)}%` }]} />
              </View>
              <Text style={styles.barValue}>{fmtCents(cents)}</Text>
            </View>
          ))}
        </Card>
      )}

      <SectionLabel>Quote win rate</SectionLabel>
      <Card>
        {decided.length === 0 ? (
          <Text style={styles.meta}>No decided quotes yet — win rate shows up once customers approve or decline.</Text>
        ) : (
          <>
            <Text style={styles.bigNum}>{winRate}%</Text>
            <Text style={styles.meta}>{won} won of {decided.length} decided ({decided.length - won} declined or expired)</Text>
          </>
        )}
      </Card>

      <SectionLabel>Lead funnel</SectionLabel>
      {leads.rows.length === 0 ? (
        <Empty message="No leads yet." />
      ) : (
        <Card>
          {funnelCounts.map((f) => (
            <View key={f.status} style={styles.barRow}>
              <Text style={[styles.barLabel, styles.capitalize]}>{f.status}</Text>
              <View style={styles.barTrack}>
                <View style={[styles.barFill, styles.barFillInfo, { width: `${Math.max(4, (f.count / funnelMax) * 100)}%` }]} />
              </View>
              <Text style={styles.barValue}>{f.count}</Text>
            </View>
          ))}
        </Card>
      )}

      <SectionLabel>Receivables aging</SectionLabel>
      {openInvoices.length === 0 ? (
        <Empty message="Nothing outstanding — every sent invoice is collected." />
      ) : (
        <Card>
          <Text style={[styles.bigNum, { marginBottom: Spacing.sm }]}>{fmtCents(totalReceivable)}</Text>
          {agingBuckets.map((b) => (
            <View key={b.bucket} style={styles.agingRow}>
              <Text style={styles.meta}>{b.bucket}</Text>
              <Text style={styles.agingAmt}>{fmtCents(b.cents)}</Text>
            </View>
          ))}
        </Card>
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  screen: { padding: Spacing.lg, paddingBottom: Spacing.xxxl },
  meta: { fontSize: FontSizes.xs, color: Colors.slate, marginTop: 1 },
  capitalize: { textTransform: 'capitalize' },
  bigNum: { fontSize: FontSizes.xxl, fontWeight: '900', color: Colors.accent },
  barRow: { flexDirection: 'row', alignItems: 'center', gap: Spacing.sm, paddingVertical: 6 },
  barLabel: { width: 56, fontSize: FontSizes.xs, color: Colors.slate },
  barTrack: { flex: 1, height: 10, borderRadius: Radius.pill, backgroundColor: Colors.paper, overflow: 'hidden' },
  barFill: { height: '100%', backgroundColor: Colors.accent, borderRadius: Radius.pill },
  barFillInfo: { backgroundColor: Colors.info },
  barValue: { width: 74, textAlign: 'right', fontSize: FontSizes.xs, fontWeight: '800', color: Colors.ink, fontVariant: ['tabular-nums'] },
  agingRow: { flexDirection: 'row', justifyContent: 'space-between', paddingVertical: 5 },
  agingAmt: { fontSize: FontSizes.sm, fontWeight: '800', color: Colors.ink, fontVariant: ['tabular-nums'] },
});

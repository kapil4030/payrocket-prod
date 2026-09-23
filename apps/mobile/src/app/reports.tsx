/**
 * Reports — docs/15 P1.8, all six now: revenue by month, quote win rate, the
 * lead funnel, and receivables aging computed client-side from
 * RLS-selectable tables, plus tech performance and crew utilization from the
 * server (report.techPerformance / report.crewUtilization — per-job costing
 * aggregated in one pass, ledger-exact, instead of an N+1 from the phone).
 */
import React, { useEffect, useState } from 'react';

import { ScrollView, StyleSheet, Text, View } from 'react-native';

import { useCommand, useSelect } from '@/lib/data';
import { useSession } from '@/lib/session-context';
import { fmtCents } from '@/lib/money';
import { Colors, FontSizes, Spacing, Radius } from '@/lib/theme';
import { Card, Empty, ErrorNote, Loading, SectionLabel } from '@/lib/ui';

interface InvoiceReportRow { id: string; status: string; amount_cents: string | number; due_on: string | null; paid_at: string | null }
interface EstimateReportRow { id: string; status: string; created_at: string }
interface LeadReportRow { id: string; status: string; created_at: string }

function monthKey(iso: string): string {
  const d = new Date(iso);
  // "Sep 2026", not "Sep 26" (which read as a date — docs/17 P1).
  return d.toLocaleDateString(undefined, { month: 'short', year: 'numeric' });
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

interface TechPerfRow {
  technicianId: string; name: string; jobsDone: number; minutesClocked: number;
  utilizationPct: number | null; unrated: boolean;
  priceCents: number; laborCostCents: number; expenseCents: number; profitCents: number; marginPct: number | null;
}
interface CrewUtilRow {
  crewId: string; name: string; members: number; jobsDone: number; minutesClocked: number;
  utilizationPct: number | null; profitCents: number; marginPct: number | null; priceCents: number;
}

const hrs = (min: number) => `${(min / 60).toFixed(min % 60 === 0 ? 0 : 1)}h`;

export default function ReportsScreen() {
  const cmd = useCommand();
  const { status: sessionStatus } = useSession();
  const [techRows, setTechRows] = useState<TechPerfRow[] | null>(null);
  const [crewRows, setCrewRows] = useState<CrewUtilRow[] | null>(null);
  // Wait for the session to hydrate: on a cold load / refresh these fired with no token and the
  // sections then claimed "no data yet" (docs/17 P1). A failed call stays null (loading), not [].
  useEffect(() => {
    if (sessionStatus !== 'signed_in') return;
    void cmd.run('report.techPerformance', {}).then((r) => { if (r) setTechRows((r as { rows: TechPerfRow[] }).rows ?? []); });
    void cmd.run('report.crewUtilization', {}).then((r) => { if (r) setCrewRows((r as { rows: CrewUtilRow[] }).rows ?? []); });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionStatus]);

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

      <SectionLabel>Collected by month</SectionLabel>
      {revenueRows.length === 0 ? (
        <Empty message="Nothing collected yet — paid invoices show up here by the month they were paid." />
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

      <SectionLabel>Tech performance — last 30 days</SectionLabel>
      {!techRows || techRows.length === 0 ? (
        <Empty message="Shows up once completed jobs have a lead and clocked time." />
      ) : (
        <Card>
          {techRows.map((t) => (
            <View key={t.technicianId} style={styles.perfRow}>
              <View style={{ flex: 1 }}>
                <Text style={styles.perfName}>{t.name}</Text>
                <Text style={styles.meta}>
                  {t.jobsDone} job{t.jobsDone === 1 ? '' : 's'} · {hrs(t.minutesClocked)} clocked
                  {t.utilizationPct !== null ? ` · ${t.utilizationPct}% booked` : ''}
                  {t.unrated ? ' · set their hourly cost for a true number' : ''}
                </Text>
              </View>
              <View style={{ alignItems: 'flex-end' }}>
                <Text style={styles.agingAmt}>{fmtCents(t.profitCents)}</Text>
                <Text style={styles.meta}>{t.unrated ? 'profit before labor' : t.marginPct !== null ? `${t.marginPct}% margin` : 'profit'}</Text>
              </View>
            </View>
          ))}
        </Card>
      )}

      <SectionLabel>Crew utilization — last 30 days</SectionLabel>
      {!crewRows || crewRows.length === 0 ? (
        <Empty message="No active crews yet — create one under Team & crews." />
      ) : (
        <Card>
          {crewRows.map((c) => (
            <View key={c.crewId} style={styles.perfRow}>
              <View style={{ flex: 1 }}>
                <Text style={styles.perfName}>{c.name}</Text>
                <Text style={styles.meta}>
                  {c.members} member{c.members === 1 ? '' : 's'} · {c.jobsDone} job{c.jobsDone === 1 ? '' : 's'} · {hrs(c.minutesClocked)} clocked
                </Text>
              </View>
              <View style={{ alignItems: 'flex-end' }}>
                <Text style={styles.agingAmt}>{c.utilizationPct !== null ? `${c.utilizationPct}%` : '—'}</Text>
                <Text style={styles.meta}>utilized · {fmtCents(c.profitCents)} profit</Text>
              </View>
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
  perfRow: { flexDirection: 'row', alignItems: 'center', gap: Spacing.md, paddingVertical: 7 },
  perfName: { fontSize: FontSizes.base, fontWeight: '700', color: Colors.ink },
  agingAmt: { fontSize: FontSizes.sm, fontWeight: '800', color: Colors.ink, fontVariant: ['tabular-nums'] },
});

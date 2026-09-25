/**
 * Work — the estimate -> job -> invoice lifecycle in one place (docs/18
 * nav parity, principle 7), instead of estimates/invoices being reachable
 * only through a customer and jobs living on their own tab. Three segments
 * over data every screen here already reads elsewhere through RLS -- no new
 * backend, just a shared destination. Detail pages (job/[id], estimate/[id],
 * invoice/[id]) are unchanged; this is a browsing surface only.
 */
import { useRouter } from 'expo-router';
import React, { useState } from 'react';
import { RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native';

import type { CustomerRow, EstimateRow, InvoiceRow } from '@field-os/client';

import { fmtDay } from '@/lib/dates';
import { useSelect } from '@/lib/data';
import { fmtCents } from '@/lib/money';
import { Colors, FontSizes, Radius, Spacing } from '@/lib/theme';
import { Badge, Button, Card, Empty, ErrorNote, Loading, SectionLabel } from '@/lib/ui';
import { JobCard } from '@/app/(tabs)/jobs';
import type { BoardRow } from '@/app/(tabs)/jobs';

const EST_TONE: Record<EstimateRow['status'], 'info' | 'success' | 'warning' | 'danger'> = {
  draft: 'info', sent: 'warning', changes_requested: 'warning', approved: 'success', declined: 'danger', expired: 'danger',
};
const INV_TONE: Record<InvoiceRow['status'], 'info' | 'success' | 'warning' | 'danger'> = {
  draft: 'info', sent: 'warning', paid: 'success', overdue: 'danger', void: 'danger', refunded: 'info',
};

type Segment = 'estimates' | 'jobs' | 'invoices';
// Customer-facing word is "Quote" everywhere (docs/17 P1); the data model keeps `estimate`.
const SEG_LABEL: Record<Segment, string> = { estimates: 'Quotes', jobs: 'Jobs', invoices: 'Invoices' };

function dayLabel(date: string | null, today: string): string {
  if (!date) return 'Needs a slot';
  if (date === today) return 'Today';
  const t = new Date(`${today}T00:00:00`);
  t.setDate(t.getDate() + 1);
  if (date === t.toISOString().slice(0, 10)) return 'Tomorrow';
  return new Date(`${date}T00:00:00`).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
}

export default function WorkScreen() {
  const [segment, setSegment] = useState<Segment>('jobs');
  const router = useRouter();
  const today = new Date().toISOString().slice(0, 10);

  // No estimate/invoice-with-customer view exists (only job_with_assignees
  // does) -- rather than add one, join customer names client-side off the
  // same customer select every other screen already reads through RLS.
  const customers = useSelect<Pick<CustomerRow, 'id' | 'name'>>('customer', 'select=id,name');
  const estimates = useSelect<EstimateRow & { created_at: string }>('estimate', 'select=*&order=created_at.desc');
  const jobs = useSelect<BoardRow>('job_with_assignees', 'select=*&order=date.asc.nullsfirst,status');
  const invoices = useSelect<InvoiceRow>('invoice', 'select=*&order=issued_on.desc.nullslast');
  const customerName = (id: string) => customers.rows.find((c) => c.id === id)?.name ?? 'Customer';

  const activeJobs = jobs.rows.filter((j) => j.status !== 'paid');
  const jobGroups = new Map<string, BoardRow[]>();
  for (const j of activeJobs) {
    const key = dayLabel(j.date, today);
    jobGroups.set(key, [...(jobGroups.get(key) ?? []), j]);
  }

  return (
    <ScrollView
      contentContainerStyle={styles.screen}
      refreshControl={<RefreshControl refreshing={jobs.loading} onRefresh={() => { customers.refresh(); estimates.refresh(); jobs.refresh(); invoices.refresh(); }} tintColor={Colors.navy} />}
    >
      {estimates.error ? <ErrorNote message={estimates.error} onRetry={estimates.refresh} /> : null}
      {jobs.error ? <ErrorNote message={jobs.error} onRetry={jobs.refresh} /> : null}
      {invoices.error ? <ErrorNote message={invoices.error} onRetry={invoices.refresh} /> : null}

      <View style={styles.segmentRow}>
        {(['estimates', 'jobs', 'invoices'] as Segment[]).map((s) => (
          <View key={s} style={{ flex: 1 }}>
            <Button
              label={`${SEG_LABEL[s]}${segment === s ? ' ✓' : ''}`}
              variant={segment === s ? 'secondary' : 'ghost'}
              onPress={() => setSegment(s)}
            />
          </View>
        ))}
      </View>

      {segment === 'estimates' && (
        estimates.loading && estimates.rows.length === 0 ? (
          <Loading label="Loading quotes…" />
        ) : estimates.rows.length === 0 ? (
          <Empty message="No quotes yet. Start one from a customer." />
        ) : (
          <Card style={{ paddingVertical: Spacing.xs }}>
            {estimates.rows.map((e, i) => (
              <View key={e.id} style={[styles.listRow, i < estimates.rows.length - 1 && styles.rowBorder]}>
                <View style={{ flex: 1 }}>
                  <Text style={styles.rowTitle} accessibilityRole="link" onPress={() => router.push(`/estimate/${e.id}`)}>{e.title}</Text>
                  <Text style={styles.meta}>{customerName(e.customer_id)} · {fmtCents(e.total_cents)} · {e.trade}</Text>
                </View>
                <Badge label={e.status} tone={EST_TONE[e.status]} />
              </View>
            ))}
          </Card>
        )
      )}

      {segment === 'jobs' && (
        jobs.loading && jobs.rows.length === 0 ? (
          <Loading label="Loading jobs…" />
        ) : activeJobs.length === 0 ? (
          <Empty message="No open jobs. Approve a quote and the job appears here." />
        ) : (
          [...jobGroups.entries()].map(([label, rows]) => (
            <View key={label}>
              <SectionLabel>{`${label} · ${rows.length}`}</SectionLabel>
              {rows.map((job) => (
                <JobCard key={job.id} job={job} onPress={() => router.push(`/job/${job.id}`)} />
              ))}
            </View>
          ))
        )
      )}

      {segment === 'invoices' && (
        invoices.loading && invoices.rows.length === 0 ? (
          <Loading label="Loading invoices…" />
        ) : invoices.rows.length === 0 ? (
          <Empty message="No invoices yet." />
        ) : (
          <Card style={{ paddingVertical: Spacing.xs }}>
            {invoices.rows.map((inv, i) => (
              <View key={inv.id} style={[styles.listRow, i < invoices.rows.length - 1 && styles.rowBorder]}>
                <View style={{ flex: 1 }}>
                  <Text style={styles.rowTitle} accessibilityRole="link" onPress={() => router.push(`/invoice/${inv.id}`)}>{inv.title}</Text>
                  <Text style={styles.meta}>{customerName(inv.customer_id)} · {fmtCents(inv.amount_cents)}{inv.due_on ? ` · due ${fmtDay(inv.due_on)}` : ''}</Text>
                </View>
                <Badge label={inv.status} tone={INV_TONE[inv.status]} />
              </View>
            ))}
          </Card>
        )
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  screen: { padding: Spacing.lg, paddingBottom: Spacing.xxxl },
  segmentRow: { flexDirection: 'row', gap: Spacing.xs, marginBottom: Spacing.md },
  listRow: { flexDirection: 'row', alignItems: 'center', paddingVertical: Spacing.sm, paddingHorizontal: Spacing.sm, gap: Spacing.sm },
  rowBorder: { borderBottomWidth: 1, borderBottomColor: Colors.line },
  rowTitle: { fontSize: FontSizes.sm, fontWeight: '800', color: Colors.info },
  meta: { fontSize: FontSizes.xs, color: Colors.slate, marginTop: 2 },
});

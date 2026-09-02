/** Quote detail: line items and the decision flow. Sending locks the scope;
 * approval births the JOB in the same server transaction. */
import { useLocalSearchParams, useRouter } from 'expo-router';
import React, { useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';

import { useCommand, useSelect } from '@/lib/data';
import { fmtCents } from '@/lib/money';
import { useSession, useSessionStore } from '@/lib/session-context';
import { Colors, FontSizes, Radius, Spacing } from '@/lib/theme';
import { Badge, Button, Card, Empty, ErrorNote, Loading, SectionLabel } from '@/lib/ui';

interface EstRow {
  id: string;
  customer_id: string;
  job_id: string | null;
  title: string;
  trade: string;
  notes: string;
  status: 'draft' | 'sent' | 'approved' | 'declined' | 'expired';
  total_cents: string | number;
  line_items: { description: string; qty: number; unit_cents: number }[];
}

export default function EstimateDetailScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const estimates = useSelect<EstRow>('estimate', `id=eq.${id}`);
  const cmd = useCommand();
  const router = useRouter();
  const session = useSession();
  const store = useSessionStore();
  const canDecide = session.actor?.role !== 'technician';
  const [shareUrl, setShareUrl] = useState<string | null>(null);
  const [shareErr, setShareErr] = useState<string | null>(null);

  const e = estimates.rows[0];
  if (estimates.loading && !e) return <Loading label="Loading quote…" />;
  if (!e) return <Empty message={estimates.error ?? 'Quote not found.'} />;

  async function approve() {
    const out = await cmd.run('estimate.approve', { estimateId: e.id });
    if (out) router.push(`/job/${out.jobId}`);
  }

  return (
    <ScrollView contentContainerStyle={styles.screen}>
      {cmd.error ? <ErrorNote message={cmd.error} onRetry={cmd.clearError} /> : null}

      <Card>
        <View style={styles.head}>
          <View style={{ flex: 1 }}>
            <Text style={styles.title}>{e.title}</Text>
            <Text style={styles.meta}>{e.trade}</Text>
          </View>
          <Badge
            label={e.status}
            tone={e.status === 'approved' ? 'success' : e.status === 'sent' ? 'warning' : e.status === 'draft' ? 'info' : 'danger'}
          />
        </View>

        {e.line_items.map((li, i) => (
          <View key={i} style={styles.itemRow}>
            <Text style={styles.itemDesc}>{li.description}{li.qty > 1 ? `  ×${li.qty}` : ''}</Text>
            <Text style={styles.itemAmt}>{fmtCents(li.unit_cents)}{li.qty > 1 ? ' ea' : ''}</Text>
          </View>
        ))}
        <View style={styles.totalRow}>
          <Text style={styles.totalLabel}>Total</Text>
          <Text style={styles.totalAmt}>{fmtCents(e.total_cents)}</Text>
        </View>
        {e.notes ? <Text style={styles.notes}>{e.notes}</Text> : null}
      </Card>

      {canDecide && (
        <>
          <SectionLabel>Actions</SectionLabel>
          <Card>
            {e.status === 'draft' && (
              <Button label={cmd.busy ? 'Working…' : 'Send to customer'} onPress={() => void cmd.run('estimate.send', { estimateId: e.id })} disabled={cmd.busy} />
            )}
            {e.status === 'sent' && (
              <>
                <Button
                  label="Get the customer's link"
                  variant="secondary"
                  onPress={() => {
                    setShareErr(null);
                    store.client().shareLink('estimate', e.id).then((o) => setShareUrl(o.url)).catch((err) => setShareErr(err instanceof Error ? err.message : 'Could not create the link'));
                  }}
                />
                <Button label={cmd.busy ? 'Working…' : 'Customer said YES — approve'} onPress={approve} disabled={cmd.busy} />
                <Button label="Customer declined" variant="ghost" onPress={() => void cmd.run('estimate.decline', { estimateId: e.id })} disabled={cmd.busy} />
              </>
            )}
            {shareErr ? <Text style={[styles.meta, { color: Colors.danger }]}>{shareErr}</Text> : null}
            {shareUrl && (
              <View style={styles.shareBox}>
                <Text style={styles.meta}>Text this to the customer — they can approve right from their phone (valid 30 days):</Text>
                <Text selectable style={styles.shareUrl}>{shareUrl}</Text>
              </View>
            )}
            {e.status === 'approved' && e.job_id && (
              <Button label="Open the job" variant="secondary" onPress={() => router.push(`/job/${e.job_id}`)} />
            )}
            {(e.status === 'declined' || e.status === 'expired') && (
              <Text style={styles.meta}>This quote is closed. Create a fresh one from the customer's page if the work is back on.</Text>
            )}
          </Card>
        </>
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  screen: { padding: Spacing.lg, paddingBottom: Spacing.xxxl },
  head: { flexDirection: 'row', alignItems: 'flex-start', gap: Spacing.sm, marginBottom: Spacing.md },
  title: { fontSize: FontSizes.lg, fontWeight: '900', color: Colors.ink },
  meta: { fontSize: FontSizes.xs, color: Colors.slate, marginTop: 2 },
  itemRow: { flexDirection: 'row', justifyContent: 'space-between', paddingVertical: Spacing.xs },
  itemDesc: { flex: 1, fontSize: FontSizes.sm, color: Colors.ink },
  itemAmt: { fontSize: FontSizes.sm, color: Colors.slate },
  totalRow: { flexDirection: 'row', justifyContent: 'space-between', borderTopWidth: 1, borderTopColor: Colors.line, paddingTop: Spacing.sm, marginTop: Spacing.xs },
  totalLabel: { fontSize: FontSizes.base, fontWeight: '900', color: Colors.ink },
  totalAmt: { fontSize: FontSizes.base, fontWeight: '900', color: Colors.accent },
  notes: { fontSize: FontSizes.xs, color: Colors.slate, marginTop: Spacing.sm, fontStyle: 'italic' },
  shareBox: { marginTop: Spacing.sm },
  shareUrl: {
    fontSize: FontSizes.xs, color: Colors.ink, backgroundColor: Colors.paper, borderWidth: 1,
    borderColor: Colors.line, borderRadius: Radius.md, padding: Spacing.sm, marginTop: Spacing.xs,
  },
});

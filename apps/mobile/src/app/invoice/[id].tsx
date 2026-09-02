/** Invoice detail — the spine's last stop (Sep-1 decision: no payments yet).
 * Sending puts it on the books via the server's balanced ledger event. */
import { useLocalSearchParams, useRouter } from 'expo-router';
import React, { useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';

import { useCommand, useSelect } from '@/lib/data';
import { fmtCents } from '@/lib/money';
import { useSession, useSessionStore } from '@/lib/session-context';
import { Colors, FontSizes, Radius, Spacing } from '@/lib/theme';
import { Badge, Button, Card, Empty, ErrorNote, Loading, SectionLabel } from '@/lib/ui';

interface InvRow {
  id: string;
  customer_id: string;
  job_id: string | null;
  title: string;
  status: 'draft' | 'sent' | 'paid' | 'overdue' | 'void';
  amount_cents: string | number;
  issued_on: string | null;
  due_on: string | null;
  line_items: { description: string; qty: number; unit_cents: number }[];
}

export default function InvoiceDetailScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const invoices = useSelect<InvRow>('invoice', `id=eq.${id}`);
  const cmd = useCommand();
  const router = useRouter();
  const session = useSession();
  const store = useSessionStore();
  const canManage = session.actor?.role !== 'technician';
  const [shareUrl, setShareUrl] = useState<string | null>(null);
  const [shareErr, setShareErr] = useState<string | null>(null);

  const inv = invoices.rows[0];
  if (invoices.loading && !inv) return <Loading label="Loading invoice…" />;
  if (!inv) return <Empty message={invoices.error ?? 'Invoice not found.'} />;

  const tone = inv.status === 'paid' ? 'success' : inv.status === 'sent' ? 'warning' : inv.status === 'overdue' || inv.status === 'void' ? 'danger' : 'info';

  return (
    <ScrollView contentContainerStyle={styles.screen}>
      {cmd.error ? <ErrorNote message={cmd.error} onRetry={cmd.clearError} /> : null}

      <Card>
        <View style={styles.head}>
          <View style={{ flex: 1 }}>
            <Text style={styles.title}>{inv.title}</Text>
            <Text style={styles.meta}>
              {inv.issued_on ? `Issued ${inv.issued_on}` : 'Not issued yet'}
              {inv.due_on ? ` · due ${inv.due_on}` : ''}
            </Text>
          </View>
          <Badge label={inv.status} tone={tone} />
        </View>

        {inv.line_items.map((li, i) => (
          <View key={i} style={styles.itemRow}>
            <Text style={styles.itemDesc}>{li.description}{li.qty > 1 ? `  ×${li.qty}` : ''}</Text>
            <Text style={styles.itemAmt}>{fmtCents(li.unit_cents)}{li.qty > 1 ? ' ea' : ''}</Text>
          </View>
        ))}
        <View style={styles.totalRow}>
          <Text style={styles.totalLabel}>Amount</Text>
          <Text style={styles.totalAmt}>{fmtCents(inv.amount_cents)}</Text>
        </View>
      </Card>

      {canManage && (
        <>
          <SectionLabel>Actions</SectionLabel>
          <Card>
            {inv.status === 'draft' && (
              <Button label={cmd.busy ? 'Working…' : 'Send the invoice'} onPress={() => void cmd.run('invoice.send', { invoiceId: inv.id })} disabled={cmd.busy} />
            )}
            {(inv.status === 'draft' || inv.status === 'sent' || inv.status === 'overdue') && (
              <Button label={cmd.busy ? 'Working…' : 'Void'} variant="danger" onPress={() => void cmd.run('invoice.void', { invoiceId: inv.id })} disabled={cmd.busy} />
            )}
            {(inv.status === 'sent' || inv.status === 'overdue') && (
              <Button
                label="Get the customer's link"
                variant="secondary"
                onPress={() => {
                  setShareErr(null);
                  store.client().shareLink('invoice', inv.id).then((o) => setShareUrl(o.url)).catch((err) => setShareErr(err instanceof Error ? err.message : 'Could not create the link'));
                }}
              />
            )}
            {shareErr ? <Text style={[styles.meta, { color: Colors.danger }]}>{shareErr}</Text> : null}
            {shareUrl && (
              <View style={{ marginTop: Spacing.sm }}>
                <Text style={styles.meta}>Text this to the customer — they can see the invoice any time:</Text>
                <Text selectable style={styles.shareUrl}>{shareUrl}</Text>
              </View>
            )}
            {inv.status === 'sent' && (
              <Text style={styles.meta}>Sent — on the books as receivable. Payment collection returns in a later phase.</Text>
            )}
            {inv.job_id && <Button label="Open the job" variant="ghost" onPress={() => router.push(`/job/${inv.job_id}`)} />}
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
  shareUrl: {
    fontSize: FontSizes.xs, color: Colors.ink, backgroundColor: Colors.paper, borderWidth: 1,
    borderColor: Colors.line, borderRadius: Radius.md, padding: Spacing.sm, marginTop: Spacing.xs,
  },
});

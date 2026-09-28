/** Invoice detail — the spine's last stop (Sep-1 decision: no payments yet).
 * Sending puts it on the books via the server's balanced ledger event. */
import { useLocalSearchParams, useRouter } from 'expo-router';
import React, { useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';

import { fmtDay } from '@/lib/dates';
import { useCommand, useSelect } from '@/lib/data';
import { notify } from '@/lib/notice';
import { fmtCents } from '@/lib/money';
import { useSession, useSessionStore } from '@/lib/session-context';
import { Colors, FontSizes, Radius, Spacing } from '@/lib/theme';
import { Badge, Button, Card, Empty, ErrorNote, Loading, SectionLabel } from '@/lib/ui';

interface InvRow {
  id: string;
  customer_id: string;
  job_id: string | null;
  title: string;
  status: 'draft' | 'sent' | 'paid' | 'overdue' | 'void' | 'refunded';
  amount_cents: string | number;
  issued_on: string | null;
  due_on: string | null;
  tax_cents: string | number;
  tax_rate_bps: number;
  line_items: { description: string; qty: number; unit_cents: number; taxable?: boolean }[];
}

export default function InvoiceDetailScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const invoices = useSelect<InvRow>('invoice', `id=eq.${id}`);
  const customers = useSelect<{ id: string; name: string; phone: string }>(
    'customer', `id=eq.${invoices.rows[0]?.customer_id ?? 'none'}&select=id,name,phone`,
  );
  const cmd = useCommand();
  const router = useRouter();
  const session = useSession();
  const store = useSessionStore();
  const canManage = session.actor?.role !== 'technician';
  const [shareUrl, setShareUrl] = useState<string | null>(null);
  const [shareErr, setShareErr] = useState<string | null>(null);
  const [confirmVoid, setConfirmVoid] = useState(false);
  const [pickMethod, setPickMethod] = useState(false);
  const [confirmRefund, setConfirmRefund] = useState(false);
  const isOwner = session.actor?.role === 'owner';

  const inv = invoices.rows[0];
  const customer = customers.rows[0];
  if (invoices.loading && !inv) return <Loading label="Loading invoice…" />;
  if (!inv) return <Empty message={invoices.error ?? 'Invoice not found.'} />;

  async function sendInvoice() {
    const ok = await cmd.run('invoice.send', { invoiceId: inv.id });
    if (!ok) return;
    const first = customer?.name.split(' ')[0] ?? 'the customer';
    notify(customer?.phone
      ? `On the books — we texted ${first} their invoice link.`
      : `On the books — ${first} has no phone on file; grab the link below to deliver it.`);
  }

  async function markPaid(method: 'check' | 'cash' | 'card' | 'ach') {
    setPickMethod(false);
    const ok = await cmd.run('payment.record', { invoiceId: inv.id, method });
    if (ok) notify(`Collected by ${method} — cash is up, the receivable is cleared, and the job is closed out.`);
  }

  async function voidInvoice() {
    if (!confirmVoid) { setConfirmVoid(true); return; }
    const ok = await cmd.run('invoice.void', { invoiceId: inv.id });
    setConfirmVoid(false);
    if (ok) notify('Voided — your books are reversed and the original stays in the activity trail.');
  }

  async function refundInvoice() {
    if (!confirmRefund) { setConfirmRefund(true); return; }
    const ok = await cmd.run('invoice.refund', { invoiceId: inv.id });
    setConfirmRefund(false);
    if (ok) notify(`Refunded ${fmtCents(inv.amount_cents)} — the sale is reversed on your books. Hand back the check or cash; the original payment stays in the activity trail.`);
  }

  const tone = inv.status === 'paid' ? 'success' : inv.status === 'sent' ? 'warning' : inv.status === 'overdue' || inv.status === 'void' || inv.status === 'refunded' ? 'danger' : 'info';

  return (
    <ScrollView contentContainerStyle={styles.screen}>
      {cmd.error ? <ErrorNote message={cmd.error} onRetry={cmd.clearError} /> : null}

      <Card>
        <View style={styles.head}>
          <View style={{ flex: 1 }}>
            <Text style={styles.title}>{inv.title}</Text>
            <Text style={styles.meta}>
              {inv.issued_on ? `Issued ${fmtDay(inv.issued_on)}` : 'Not issued yet'}
              {inv.due_on ? ` · due ${fmtDay(inv.due_on)}` : ''}
            </Text>
          </View>
          <Badge label={inv.status} tone={tone} />
        </View>

        {inv.line_items.map((li, i) => (
          <View key={i} style={styles.itemRow}>
            <Text style={styles.itemDesc}>{li.description}{li.qty > 1 ? `  ×${li.qty}` : ''}{li.taxable === false ? ' (exempt)' : ''}</Text>
            <Text style={styles.itemAmt}>{fmtCents(li.unit_cents)}{li.qty > 1 ? ' ea' : ''}</Text>
          </View>
        ))}
        {Number(inv.tax_cents) > 0 && (
          <View style={styles.itemRow}>
            <Text style={styles.itemDesc}>Subtotal</Text>
            <Text style={styles.itemAmt}>{fmtCents(Number(inv.amount_cents) - Number(inv.tax_cents))}</Text>
          </View>
        )}
        {Number(inv.tax_cents) > 0 && (
          <View style={styles.itemRow}>
            <Text style={styles.itemDesc}>Sales tax ({(inv.tax_rate_bps / 100).toFixed(2)}%)</Text>
            <Text style={styles.itemAmt}>{fmtCents(inv.tax_cents)}</Text>
          </View>
        )}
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
              <Button label={cmd.busy ? 'Working…' : 'Send the invoice'} onPress={() => void sendInvoice()} disabled={cmd.busy} />
            )}
            {(inv.status === 'draft' || inv.status === 'sent' || inv.status === 'overdue') && (
              <>
                <Button
                  label={cmd.busy ? 'Working…' : confirmVoid ? 'Tap again to void — this cannot be undone' : 'Void'}
                  variant="danger"
                  onPress={() => void voidInvoice()}
                  disabled={cmd.busy}
                />
                {confirmVoid && <Button label="Keep the invoice" variant="ghost" onPress={() => setConfirmVoid(false)} />}
              </>
            )}
            {(inv.status === 'sent' || inv.status === 'overdue') && !pickMethod && (
              <Button label={cmd.busy ? 'Working…' : 'Record a payment'} onPress={() => setPickMethod(true)} disabled={cmd.busy} />
            )}
            {pickMethod && (
              <>
                <Text style={styles.meta}>How did {customer?.name.split(' ')[0] ?? 'the customer'} pay {fmtCents(inv.amount_cents)}?</Text>
                <Button label="Check" onPress={() => void markPaid('check')} disabled={cmd.busy} />
                <Button label="Cash" onPress={() => void markPaid('cash')} disabled={cmd.busy} />
                <Button label="Card (ran outside the app)" variant="secondary" onPress={() => void markPaid('card')} disabled={cmd.busy} />
                <Button label="Bank transfer" variant="secondary" onPress={() => void markPaid('ach')} disabled={cmd.busy} />
                <Button label="Never mind" variant="ghost" onPress={() => setPickMethod(false)} />
              </>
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
                <Text style={styles.meta}>
                  {customer?.phone ? 'Already texted when you sent it — here it is again if you need it:' : 'Text this to the customer — they can see the invoice any time:'}
                </Text>
                <Text selectable style={styles.shareUrl}>{shareUrl}</Text>
              </View>
            )}
            {inv.status === 'sent' && (
              <Text style={styles.meta}>Sent — on the books as receivable until you record the payment. Online card payment arrives with Stripe.</Text>
            )}
            {inv.status === 'paid' && (
              <Button label="View receipt" variant="secondary" onPress={() => router.push(`/receipt/${inv.id}`)} />
            )}
            {inv.status === 'paid' && isOwner && (
              <>
                <Button
                  label={cmd.busy ? 'Working…' : confirmRefund ? `Tap again to refund ${fmtCents(inv.amount_cents)} in full` : 'Refund'}
                  variant="danger"
                  onPress={() => void refundInvoice()}
                  disabled={cmd.busy}
                />
                {confirmRefund && (
                  <>
                    <Text style={styles.meta}>Full refunds only. Card payments taken online can't be refunded here until card payments are switched on — refund those in Stripe.</Text>
                    <Button label="Keep it paid" variant="ghost" onPress={() => setConfirmRefund(false)} />
                  </>
                )}
              </>
            )}
            {inv.status === 'refunded' && <Text style={styles.meta}>Refunded in full — this invoice is closed.</Text>}
            {inv.job_id && <Button label="Open the job" variant="ghost" onPress={() => router.push(`/job/${inv.job_id}`)} />}
            <Button label={customer ? `Open ${customer.name.split(' ')[0]}'s page` : 'Open customer'} variant="ghost" onPress={() => router.push(`/customer/${inv.customer_id}`)} />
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

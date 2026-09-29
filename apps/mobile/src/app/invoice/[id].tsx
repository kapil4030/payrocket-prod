/** Invoice detail — the spine's last stop. Sending puts it on the books via
 * the server's balanced ledger event. O16 (partial payments) + 0031 (manual
 * money corrections — refund part, adjust balance, reverse a payment) added
 * the balance-aware bits below; every figure shown comes from `invoice_balance`
 * or a `payment` row, never computed client-side (rule 3 applied to the UI). */
import { useLocalSearchParams, useRouter } from 'expo-router';
import React, { useState } from 'react';
import { ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';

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

interface BalanceRow { paid_cents: string | number; balance_cents: string | number; adjusted_cents: string | number; refunded_cents: string | number }
interface PayRow { id: string; method: string; amount_cents: string | number; status: string; created_at: string }

const METHOD_LABEL: Record<string, string> = { check: 'Check', cash: 'Cash', card: 'Card', ach: 'Bank transfer' };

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
  const isOwner = session.actor?.role === 'owner';
  // O16/0031: the balance view is readable by EVERY role for invoices their
  // RLS shows them (0029/0031: totals via a tenant-scoped definer function) —
  // a tech at the door must see what's still owed, not the original total
  // (O14 review). Raw payment rows stay staff-only (role_money_read).
  const balances = useSelect<BalanceRow>('invoice_balance', `invoice_id=eq.${id}`);
  const payments = useSelect<PayRow>(
    'payment', canManage ? `invoice_id=eq.${id}&select=id,method,amount_cents,status,created_at&order=created_at` : 'invoice_id=eq.__none__',
  );
  const [shareUrl, setShareUrl] = useState<string | null>(null);
  const [shareErr, setShareErr] = useState<string | null>(null);
  const [confirmVoid, setConfirmVoid] = useState(false);
  const [pickMethod, setPickMethod] = useState(false);
  const [payAmount, setPayAmount] = useState('');
  const [confirmRefund, setConfirmRefund] = useState(false);
  const [partialRefund, setPartialRefund] = useState(false);
  const [refundAmount, setRefundAmount] = useState('');
  const [refundReason, setRefundReason] = useState('');
  const [adjusting, setAdjusting] = useState(false);
  const [adjustAmount, setAdjustAmount] = useState('');
  const [adjustReason, setAdjustReason] = useState('');
  const [reversingId, setReversingId] = useState<string | null>(null);
  const [reverseReason, setReverseReason] = useState('');

  const inv = invoices.rows[0];
  const customer = customers.rows[0];
  if (invoices.loading && !inv) return <Loading label="Loading invoice…" />;
  if (!inv) return <Empty message={invoices.error ?? 'Invoice not found.'} />;

  const bal = balances.rows[0];
  const paidCents = bal ? Number(bal.paid_cents) : 0;
  const balanceCents = bal ? Number(bal.balance_cents) : (inv.status === 'sent' || inv.status === 'overdue' ? Number(inv.amount_cents) : 0);
  const isPartiallyPaid = (inv.status === 'sent' || inv.status === 'overdue') && paidCents > 0;
  const parseDollars = (s: string) => {
    const n = Math.round(Number(s.replace(/[^0-9.]/g, '')) * 100);
    return Number.isFinite(n) && n > 0 ? n : null;
  };

  async function sendInvoice() {
    const ok = await cmd.run('invoice.send', { invoiceId: inv.id });
    if (!ok) return;
    const first = customer?.name.split(' ')[0] ?? 'the customer';
    notify(customer?.phone
      ? `On the books — we texted ${first} their invoice link.`
      : `On the books — ${first} has no phone on file; grab the link below to deliver it.`);
  }

  async function markPaid(method: 'check' | 'cash' | 'card' | 'ach') {
    const amountCents = payAmount.trim() ? parseDollars(payAmount) : undefined;
    if (payAmount.trim() && amountCents === null) return;
    setPickMethod(false);
    setPayAmount('');
    const r = await cmd.run('payment.record', { invoiceId: inv.id, method, ...(amountCents ? { amountCents } : {}) });
    if (r) {
      notify(r.balanceCents > 0
        ? `Collected by ${method} — $${(r.balanceCents / 100).toFixed(2)} still owed.`
        : `Collected by ${method} — cash is up, the receivable is cleared, and the job is closed out.`);
      balances.refresh();
      payments.refresh();
    }
  }

  async function voidInvoice() {
    if (!confirmVoid) { setConfirmVoid(true); return; }
    const ok = await cmd.run('invoice.void', { invoiceId: inv.id });
    setConfirmVoid(false);
    if (ok) notify('Voided — your books are reversed and the original stays in the activity trail.');
  }

  async function refundInvoice() {
    if (partialRefund) {
      const amountCents = parseDollars(refundAmount);
      if (!amountCents) return;
      const r = await cmd.run('invoice.refund', { invoiceId: inv.id, amountCents, reason: refundReason.trim() || undefined });
      if (r) {
        notify(`Refunded $${(amountCents / 100).toFixed(2)} — the sale is reversed on your books for that much. Hand back the check or cash.`);
        setPartialRefund(false);
        setRefundAmount('');
        setRefundReason('');
        setConfirmRefund(false);
        balances.refresh();
        payments.refresh();
      }
      return;
    }
    if (!confirmRefund) { setConfirmRefund(true); return; }
    const ok = await cmd.run('invoice.refund', { invoiceId: inv.id });
    setConfirmRefund(false);
    if (ok) {
      notify(`Refunded ${fmtCents(inv.amount_cents)} — the sale is reversed on your books. Hand back the check or cash; the original payment stays in the activity trail.`);
      balances.refresh();
      payments.refresh();
    }
  }

  async function adjustBalance() {
    const amountCents = parseDollars(adjustAmount);
    if (!amountCents || !adjustReason.trim()) return;
    const r = await cmd.run('invoice.adjust', { invoiceId: inv.id, amountCents, reason: adjustReason.trim() });
    if (r) {
      notify(r.balanceCents > 0
        ? `Took $${(amountCents / 100).toFixed(2)} off — $${(r.balanceCents / 100).toFixed(2)} still owed.`
        : `Took $${(amountCents / 100).toFixed(2)} off — the balance is clear, the invoice closes as paid.`);
      setAdjusting(false);
      setAdjustAmount('');
      setAdjustReason('');
      balances.refresh();
    }
  }

  async function reversePayment(paymentId: string) {
    if (!reverseReason.trim()) return;
    const r = await cmd.run('payment.reverse', { paymentId, reason: reverseReason.trim() });
    if (r) {
      notify("Payment reversed — it's owed again.");
      setReversingId(null);
      setReverseReason('');
      balances.refresh();
      payments.refresh();
    }
  }

  const tone = inv.status === 'paid' ? 'success'
    : isPartiallyPaid ? 'info'
    : inv.status === 'sent' ? 'warning'
    : inv.status === 'overdue' || inv.status === 'void' || inv.status === 'refunded' ? 'danger' : 'info';
  const statusLabel = isPartiallyPaid ? 'partially paid' : inv.status;
  const liveRows = payments.rows.filter((p) => p.status === 'succeeded');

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
          <Badge label={statusLabel} tone={tone} />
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
        {bal && (isPartiallyPaid || Number(bal.adjusted_cents) > 0 || Number(bal.refunded_cents) > 0) && (
          <>
            {paidCents > 0 && (
              <View style={styles.itemRow}>
                <Text style={styles.itemDesc}>Paid so far</Text>
                <Text style={styles.itemAmt}>{fmtCents(paidCents)}</Text>
              </View>
            )}
            {Number(bal.adjusted_cents) > 0 && (
              <View style={styles.itemRow}>
                <Text style={styles.itemDesc}>Adjusted off</Text>
                <Text style={styles.itemAmt}>{fmtCents(bal.adjusted_cents)}</Text>
              </View>
            )}
            {Number(bal.refunded_cents) > 0 && (
              <View style={styles.itemRow}>
                <Text style={styles.itemDesc}>Refunded</Text>
                <Text style={styles.itemAmt}>{fmtCents(bal.refunded_cents)}</Text>
              </View>
            )}
            {(inv.status === 'sent' || inv.status === 'overdue') && (
              <View style={styles.totalRow}>
                <Text style={styles.totalLabel}>Still owed</Text>
                <Text style={styles.totalAmt}>{fmtCents(balanceCents)}</Text>
              </View>
            )}
          </>
        )}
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
              <Button label={cmd.busy ? 'Working…' : 'Record a payment'} onPress={() => { setPickMethod(true); setPayAmount(((balanceCents || Number(inv.amount_cents)) / 100).toFixed(2)); }} disabled={cmd.busy} />
            )}
            {pickMethod && (
              <>
                <Text style={styles.meta}>How much did {customer?.name.split(' ')[0] ?? 'the customer'} pay, and how?</Text>
                <View style={styles.amountRow}>
                  <Text style={styles.dollarSign}>$</Text>
                  <TextInputAmount value={payAmount} onChangeText={setPayAmount} />
                </View>
                <Button label="Check" onPress={() => void markPaid('check')} disabled={cmd.busy} />
                <Button label="Cash" onPress={() => void markPaid('cash')} disabled={cmd.busy} />
                <Button label="Card (ran outside the app)" variant="secondary" onPress={() => void markPaid('card')} disabled={cmd.busy} />
                <Button label="Bank transfer" variant="secondary" onPress={() => void markPaid('ach')} disabled={cmd.busy} />
                <Button label="Never mind" variant="ghost" onPress={() => { setPickMethod(false); setPayAmount(''); }} />
              </>
            )}
            {(inv.status === 'sent' || inv.status === 'overdue') && !adjusting && (
              <Button label="Adjust balance…" variant="secondary" onPress={() => { setAdjusting(true); setAdjustAmount((balanceCents / 100).toFixed(2)); }} disabled={cmd.busy} />
            )}
            {adjusting && (
              <>
                <Text style={styles.meta}>Take money off the balance — a discount, goodwill, a short-pay you're accepting.</Text>
                <View style={styles.amountRow}>
                  <Text style={styles.dollarSign}>$</Text>
                  <TextInputAmount value={adjustAmount} onChangeText={setAdjustAmount} />
                </View>
                <TextInputReason value={adjustReason} onChangeText={setAdjustReason} placeholder="Why? (goes in the books)" />
                <Button label={cmd.busy ? 'Working…' : 'Take it off'} onPress={() => void adjustBalance()} disabled={cmd.busy || !adjustAmount.trim() || !adjustReason.trim()} />
                <Button label="Never mind" variant="ghost" onPress={() => { setAdjusting(false); setAdjustAmount(''); setAdjustReason(''); }} />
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
            {inv.status === 'paid' && isOwner && !partialRefund && (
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
                {!confirmRefund && (
                  <Button label="Refund part…" variant="secondary" onPress={() => setPartialRefund(true)} disabled={cmd.busy} />
                )}
              </>
            )}
            {partialRefund && (
              <>
                <Text style={styles.meta}>Refund some of it back — a goodwill credit, a partial return.</Text>
                <View style={styles.amountRow}>
                  <Text style={styles.dollarSign}>$</Text>
                  <TextInputAmount value={refundAmount} onChangeText={setRefundAmount} />
                </View>
                <TextInputReason value={refundReason} onChangeText={setRefundReason} placeholder="Reason (optional)" />
                <Button label={cmd.busy ? 'Working…' : 'Refund that much'} variant="danger" onPress={() => void refundInvoice()} disabled={cmd.busy || !refundAmount.trim()} />
                <Button label="Never mind" variant="ghost" onPress={() => { setPartialRefund(false); setRefundAmount(''); setRefundReason(''); }} />
              </>
            )}
            {inv.status === 'refunded' && <Text style={styles.meta}>Refunded in full — this invoice is closed.</Text>}
            {inv.job_id && <Button label="Open the job" variant="ghost" onPress={() => router.push(`/job/${inv.job_id}`)} />}
            <Button label={customer ? `Open ${customer.name.split(' ')[0]}'s page` : 'Open customer'} variant="ghost" onPress={() => router.push(`/customer/${inv.customer_id}`)} />
          </Card>
        </>
      )}

      {isOwner && liveRows.length > 0 && (
        <>
          <SectionLabel>Payments</SectionLabel>
          <Card style={{ paddingVertical: Spacing.xs }}>
            {liveRows.map((p, i) => (
              <View key={p.id} style={[styles.payRow, i < liveRows.length - 1 && styles.payRowBorder]}>
                <View style={{ flex: 1 }}>
                  <Text style={styles.name}>{fmtCents(p.amount_cents)} · {METHOD_LABEL[p.method] ?? p.method}</Text>
                  <Text style={styles.meta}>{fmtDay(p.created_at.slice(0, 10))}</Text>
                </View>
                {reversingId !== p.id ? (
                  <Button label="Reverse" variant="ghost" onPress={() => setReversingId(p.id)} disabled={cmd.busy} />
                ) : null}
              </View>
            ))}
            {reversingId && (
              <View style={{ marginTop: Spacing.sm }}>
                <Text style={styles.meta}>Undo this payment — a bounced check, cash entered twice, the wrong invoice. It's owed again after.</Text>
                <TextInputReason value={reverseReason} onChangeText={setReverseReason} placeholder="Why? (goes in the books)" />
                <Button label={cmd.busy ? 'Working…' : 'Reverse it'} variant="danger" onPress={() => void reversePayment(reversingId)} disabled={cmd.busy || !reverseReason.trim()} />
                <Button label="Never mind" variant="ghost" onPress={() => { setReversingId(null); setReverseReason(''); }} />
              </View>
            )}
          </Card>
        </>
      )}
    </ScrollView>
  );
}

function TextInputAmount({ value, onChangeText }: { value: string; onChangeText: (t: string) => void }) {
  return (
    <TextInput
      style={styles.amountInput}
      value={value}
      onChangeText={onChangeText}
      placeholder="0.00"
      placeholderTextColor={Colors.gray}
      keyboardType="decimal-pad"
    />
  );
}

function TextInputReason({ value, onChangeText, placeholder }: { value: string; onChangeText: (t: string) => void; placeholder: string }) {
  return (
    <TextInput
      style={styles.reasonInput}
      value={value}
      onChangeText={onChangeText}
      placeholder={placeholder}
      placeholderTextColor={Colors.gray}
      maxLength={300}
    />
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
  amountRow: { flexDirection: 'row', alignItems: 'center', gap: Spacing.xs, marginVertical: Spacing.xs },
  dollarSign: { fontSize: FontSizes.base, fontWeight: '700', color: Colors.ink },
  amountInput: {
    flex: 1, borderWidth: 1, borderColor: Colors.line, borderRadius: Radius.md, backgroundColor: Colors.white,
    paddingHorizontal: Spacing.sm, paddingVertical: Spacing.sm, fontSize: FontSizes.sm, color: Colors.ink,
  },
  reasonInput: {
    borderWidth: 1, borderColor: Colors.line, borderRadius: Radius.md, backgroundColor: Colors.white,
    paddingHorizontal: Spacing.sm, paddingVertical: Spacing.sm, fontSize: FontSizes.sm, color: Colors.ink, marginBottom: Spacing.xs,
  },
  payRow: { flexDirection: 'row', alignItems: 'center', gap: Spacing.sm, paddingVertical: Spacing.sm, paddingHorizontal: Spacing.xs },
  payRowBorder: { borderBottomWidth: 1, borderBottomColor: Colors.line },
  name: { fontSize: FontSizes.sm, fontWeight: '700', color: Colors.ink },
});

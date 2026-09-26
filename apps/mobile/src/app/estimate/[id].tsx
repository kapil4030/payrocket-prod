/** Quote detail: line items and the decision flow. Sending locks the scope;
 * approval births the JOB in the same server transaction. */
import { useLocalSearchParams, useRouter } from 'expo-router';
import React, { useState } from 'react';
import { ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';

import type { LineItemIn } from '@field-os/client';

import { useCommand, useSelect } from '@/lib/data';
import { notify } from '@/lib/notice';
import { fmtCents, parseCents } from '@/lib/money';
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
  status: 'draft' | 'sent' | 'changes_requested' | 'approved' | 'declined' | 'expired';
  total_cents: string | number;
  deposit_cents: string | number;
  tax_cents: string | number;
  tax_rate_bps: number;
  line_items: { description: string; qty: number; unit_cents: number; taxable?: boolean }[];
}

export default function EstimateDetailScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const estimates = useSelect<EstRow>('estimate', `id=eq.${id}`);
  const customers = useSelect<{ id: string; name: string; phone: string }>(
    'customer', `id=eq.${estimates.rows[0]?.customer_id ?? 'none'}&select=id,name,phone`,
  );
  const cmd = useCommand();
  const router = useRouter();
  const session = useSession();
  const store = useSessionStore();
  const canDecide = session.actor?.role !== 'technician';
  const [shareUrl, setShareUrl] = useState<string | null>(null);
  const [shareErr, setShareErr] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [editTitle, setEditTitle] = useState('');
  const [editItems, setEditItems] = useState<{ description: string; qty: string; price: string; taxable: boolean }[]>([]);
  const [editDeposit, setEditDeposit] = useState('');

  const e = estimates.rows[0];
  const customer = customers.rows[0];
  if (estimates.loading && !e) return <Loading label="Loading quote…" />;
  if (!e) return <Empty message={estimates.error ?? 'Quote not found.'} />;

  async function sendQuote() {
    const ok = await cmd.run('estimate.send', { estimateId: e.id });
    if (!ok) return;
    const first = customer?.name.split(' ')[0] ?? 'the customer';
    // `customer` can still be loading on a fast tap (its query waits on the estimate's customer_id);
    // only claim "no phone" when we actually know — otherwise stay truthful and neutral.
    notify(!customer
      ? 'Sent — the customer gets a text with their link to approve.'
      : customer.phone
        ? `Sent — we texted ${first} their link to approve from their phone.`
        : `Sent — ${first} has no phone on file, so grab the link below and deliver it yourself.`);
  }

  function startEditing() {
    setEditTitle(e.title);
    setEditItems(e.line_items.map((li) => ({ description: li.description, qty: String(li.qty), price: (li.unit_cents / 100).toFixed(2), taxable: li.taxable !== false })));
    setEditDeposit(Number(e.deposit_cents) > 0 ? (Number(e.deposit_cents) / 100).toFixed(2) : '');
    setEditing(true);
  }

  function editedLineItems(): LineItemIn[] | null {
    const out: LineItemIn[] = [];
    for (const it of editItems) {
      if (!it.description.trim() && !it.price.trim()) continue;
      const unitCents = parseCents(it.price);
      const qty = parseInt(it.qty, 10);
      if (!it.description.trim() || unitCents === null || !Number.isInteger(qty) || qty <= 0) return null;
      out.push({ description: it.description.trim(), qty, unitCents, ...(it.taxable ? {} : { taxable: false }) });
    }
    return out.length > 0 ? out : null;
  }

  async function saveEdits() {
    const lineItems = editedLineItems();
    if (!editTitle.trim() || !lineItems) return;
    const depositCents = editDeposit.trim() ? parseCents(editDeposit) : 0;
    if (depositCents === null) return;
    const ok = await cmd.run('estimate.update', { estimateId: e.id, patch: { title: editTitle.trim(), lineItems, depositCents } });
    if (ok) { setEditing(false); notify('Quote updated.'); }
  }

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
            label={e.status === 'changes_requested' ? 'changes requested' : e.status}
            tone={e.status === 'approved' ? 'success' : e.status === 'sent' || e.status === 'changes_requested' ? 'warning' : e.status === 'draft' ? 'info' : 'danger'}
          />
        </View>

        {e.line_items.map((li, i) => (
          <View key={i} style={styles.itemRow}>
            <Text style={styles.itemDesc}>{li.description}{li.qty > 1 ? `  ×${li.qty}` : ''}{li.taxable === false ? ' (exempt)' : ''}</Text>
            <Text style={styles.itemAmt}>{fmtCents(li.unit_cents)}{li.qty > 1 ? ' ea' : ''}</Text>
          </View>
        ))}
        {Number(e.tax_cents) > 0 && (
          <View style={styles.itemRow}>
            <Text style={styles.itemDesc}>Subtotal</Text>
            <Text style={styles.itemAmt}>{fmtCents(Number(e.total_cents) - Number(e.tax_cents))}</Text>
          </View>
        )}
        {Number(e.tax_cents) > 0 && (
          <View style={styles.itemRow}>
            <Text style={styles.itemDesc}>Sales tax ({(e.tax_rate_bps / 100).toFixed(2)}%)</Text>
            <Text style={styles.itemAmt}>{fmtCents(e.tax_cents)}</Text>
          </View>
        )}
        <View style={styles.totalRow}>
          <Text style={styles.totalLabel}>Total</Text>
          <Text style={styles.totalAmt}>{fmtCents(e.total_cents)}</Text>
        </View>
        {Number(e.deposit_cents) > 0 && (
          <Text style={styles.meta}>Deposit on approval: {fmtCents(e.deposit_cents)} — invoiced and texted the moment they say yes.</Text>
        )}
        {e.notes ? <Text style={styles.notes}>{e.notes}</Text> : null}
      </Card>

      {canDecide && (
        <>
          <SectionLabel>Actions</SectionLabel>
          <Card>
            {e.status === 'changes_requested' && !editing && (
              <Text style={styles.changesNote}>The customer asked for changes — their note is on the activity trail and in your Assistant queue. Edit below, then re-send.</Text>
            )}
            {(e.status === 'draft' || e.status === 'changes_requested') && !editing && (
              <>
                <Button label={cmd.busy ? 'Working…' : 'Send to customer'} onPress={() => void sendQuote()} disabled={cmd.busy} />
                <Button label="Edit the quote" variant="ghost" onPress={startEditing} />
              </>
            )}
            {(e.status === 'draft' || e.status === 'changes_requested') && editing && (
              <>
                <TextInput style={styles.input} value={editTitle} onChangeText={setEditTitle} placeholder="Quote title" placeholderTextColor={Colors.gray} accessibilityLabel="Quote title" />
                {editItems.map((it, i) => (
                  <View key={i}>
                    <View style={styles.itemEditRow}>
                      <TextInput style={[styles.input, { flex: 2, minWidth: 0, marginBottom: 0 }]} value={it.description} onChangeText={(t) => setEditItems((arr) => arr.map((x, j) => (j === i ? { ...x, description: t } : x)))} placeholder="Line item" placeholderTextColor={Colors.gray} accessibilityLabel={`Item ${i + 1} description`} />
                      <TextInput style={[styles.input, styles.small]} value={it.qty} onChangeText={(t) => setEditItems((arr) => arr.map((x, j) => (j === i ? { ...x, qty: t } : x)))} keyboardType="number-pad" placeholder="Qty" placeholderTextColor={Colors.gray} accessibilityLabel={`Item ${i + 1} quantity`} />
                      <TextInput style={[styles.input, styles.small]} value={it.price} onChangeText={(t) => setEditItems((arr) => arr.map((x, j) => (j === i ? { ...x, price: t } : x)))} keyboardType="decimal-pad" placeholder="$ each" placeholderTextColor={Colors.gray} accessibilityLabel={`Item ${i + 1} unit price`} />
                    </View>
                    <Button
                      label={it.taxable ? 'Taxable' : 'Tax-exempt (e.g. labor)'}
                      variant="ghost"
                      onPress={() => setEditItems((arr) => arr.map((x, j) => (j === i ? { ...x, taxable: !x.taxable } : x)))}
                    />
                  </View>
                ))}
                <Button label="+ Add line" variant="ghost" onPress={() => setEditItems((arr) => [...arr, { description: '', qty: '1', price: '', taxable: true }])} />
                <TextInput style={styles.input} value={editDeposit} onChangeText={setEditDeposit} keyboardType="decimal-pad" placeholder="Deposit on approval ($ — optional)" placeholderTextColor={Colors.gray} accessibilityLabel="Deposit amount" />
                <Button label={cmd.busy ? 'Saving…' : 'Save changes'} onPress={saveEdits} disabled={cmd.busy || !editTitle.trim() || !editedLineItems()} />
                <Button label="Cancel" variant="ghost" onPress={() => setEditing(false)} />
              </>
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
                <Button label="Customer declined" variant="ghost" onPress={() => void cmd.run('estimate.decline', { estimateId: e.id }).then((ok) => ok && notify('Marked declined — no job was created.'))} disabled={cmd.busy} />
              </>
            )}
            {shareErr ? <Text style={[styles.meta, { color: Colors.danger }]}>{shareErr}</Text> : null}
            {shareUrl && (
              <View style={styles.shareBox}>
                <Text style={styles.meta}>
                  {customer?.phone ? 'Already texted when you sent the quote — here it is again if you want to share it another way (valid 30 days):' : 'Text this to the customer — they can approve right from their phone (valid 30 days):'}
                </Text>
                <Text selectable style={styles.shareUrl}>{shareUrl}</Text>
              </View>
            )}
            {e.status === 'approved' && e.job_id && (
              <Button label="Open the job" variant="secondary" onPress={() => router.push(`/job/${e.job_id}`)} />
            )}
            {(e.status === 'declined' || e.status === 'expired') && (
              <>
                <Text style={styles.meta}>This quote is closed. If the work is back on, start a fresh quote from the customer's page.</Text>
                <Button label="Open the customer" variant="secondary" onPress={() => router.push(`/customer/${e.customer_id}`)} />
              </>
            )}
            <Button label={customer ? `Open ${customer.name.split(' ')[0]}'s page` : 'Open customer'} variant="ghost" onPress={() => router.push(`/customer/${e.customer_id}`)} />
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
  changesNote: { fontSize: FontSizes.xs, color: Colors.warning, lineHeight: 17, marginBottom: Spacing.sm },
  meta: { fontSize: FontSizes.xs, color: Colors.slate, marginTop: 2 },
  itemRow: { flexDirection: 'row', justifyContent: 'space-between', paddingVertical: Spacing.xs },
  itemDesc: { flex: 1, fontSize: FontSizes.sm, color: Colors.ink },
  itemAmt: { fontSize: FontSizes.sm, color: Colors.slate },
  totalRow: { flexDirection: 'row', justifyContent: 'space-between', borderTopWidth: 1, borderTopColor: Colors.line, paddingTop: Spacing.sm, marginTop: Spacing.xs },
  totalLabel: { fontSize: FontSizes.base, fontWeight: '900', color: Colors.ink },
  totalAmt: { fontSize: FontSizes.base, fontWeight: '900', color: Colors.accent },
  notes: { fontSize: FontSizes.xs, color: Colors.slate, marginTop: Spacing.sm, fontStyle: 'italic' },
  shareBox: { marginTop: Spacing.sm },
  input: {
    borderWidth: 1, borderColor: Colors.line, borderRadius: Radius.md, paddingHorizontal: Spacing.md,
    paddingVertical: 9, fontSize: FontSizes.sm, color: Colors.ink, backgroundColor: Colors.paper, marginBottom: Spacing.sm,
  },
  // minWidth 0: RN-web inputs have an intrinsic ~20ch width, so three in a row overflowed a 390px phone.
  small: { flex: 1, minWidth: 0, marginBottom: 0 },
  itemEditRow: { flexDirection: 'row', gap: Spacing.xs, marginBottom: Spacing.sm },
  shareUrl: {
    fontSize: FontSizes.xs, color: Colors.ink, backgroundColor: Colors.paper, borderWidth: 1,
    borderColor: Colors.line, borderRadius: Radius.md, padding: Spacing.sm, marginTop: Spacing.xs,
  },
});

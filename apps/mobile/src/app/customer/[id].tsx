/** Customer detail: contact card, their quotes and invoices, and the "new
 * quote" flow — line items in, server totals out (rule 3: no client money math). */
import { useLocalSearchParams, useRouter } from 'expo-router';
import React, { useState } from 'react';
import { ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';

import type { CustomerRow, EstimateRow, InvoiceRow, LineItemIn } from '@field-os/client';

import { fmtDay } from '@/lib/dates';
import { useCommand, useSelect } from '@/lib/data';
import { notify } from '@/lib/notice';
import { fmtCents, parseCents } from '@/lib/money';
import { useSession } from '@/lib/session-context';
import { Colors, FontSizes, Radius, Spacing } from '@/lib/theme';
import { Badge, Button, Card, Empty, ErrorNote, Loading, SectionLabel } from '@/lib/ui';

const EST_TONE: Record<EstimateRow['status'], 'info' | 'success' | 'warning' | 'danger'> = {
  draft: 'info', sent: 'warning', changes_requested: 'warning', approved: 'success', declined: 'danger', expired: 'danger',
};
const INV_TONE: Record<InvoiceRow['status'], 'info' | 'success' | 'warning' | 'danger'> = {
  draft: 'info', sent: 'warning', paid: 'success', overdue: 'danger', void: 'danger', refunded: 'info',
};

interface DraftItem { description: string; qty: string; price: string; taxable: boolean }

export default function CustomerDetailScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const customers = useSelect<CustomerRow>('customer', `id=eq.${id}`);
  const estimates = useSelect<EstimateRow & { created_at: string }>('estimate', `customer_id=eq.${id}&order=created_at.desc`);
  const invoices = useSelect<InvoiceRow>('invoice', `customer_id=eq.${id}&order=issued_on.desc.nullslast`);
  // Customer timeline (docs/19 S9): activity_log has no customer_id of its
  // own — action rows key off entity_type/entity_id (the job, quote, or
  // invoice acted on) — so the filter is built from every id that's really
  // this customer's: their own row plus every quote/invoice/job of theirs.
  // A job read exists only for this (the job list above the fold doesn't
  // need one); ids-only is enough, so keep the columns minimal.
  const jobs = useSelect<{ id: string }>('job', `customer_id=eq.${id}&select=id`);
  const cmd = useCommand();
  const [portalUrl, setPortalUrl] = useState<string | null>(null);
  const [confirmRevoke, setConfirmRevoke] = useState(false);
  // Maintenance plans (0014): the repeat-revenue engine, per customer.
  const plans = useSelect<{ id: string; name: string; cadence_months: number; visit_price_cents: string | number; status: string; next_visit_on: string }>(
    'service_plan', `customer_id=eq.${id}&status=neq.cancelled&order=next_visit_on`,
  );
  const [planning, setPlanning] = useState(false);
  const [planName, setPlanName] = useState('');
  const [planMonths, setPlanMonths] = useState('6');
  const [planPrice, setPlanPrice] = useState('');
  const router = useRouter();
  const session = useSession();
  const canQuote = session.actor?.role !== 'technician';

  const [quoting, setQuoting] = useState(false);
  const [title, setTitle] = useState('');
  const [trade, setTrade] = useState('');
  const [deposit, setDeposit] = useState('');
  const [items, setItems] = useState<DraftItem[]>([{ description: '', qty: '1', price: '', taxable: true }]);
  // Job templates (docs/19 #17): the one-tap quote. A template's line_items
  // are already in estimate.create's shape — picking one just pre-fills this
  // same form, no separate code path.
  const templates = useSelect<{ id: string; name: string; trade: string; line_items: { description: string; qty: number; unit_cents: number }[] }>(
    'job_template', 'active=eq.true&select=id,name,trade,line_items&order=name',
  );
  // Driveway estimating: plain words → price-book lines (estimate.draftFromWords).
  const [describe, setDescribe] = useState('');
  const [draftMsg, setDraftMsg] = useState('');
  const [editing, setEditing] = useState(false);
  const [edit, setEdit] = useState({ phone: '', email: '', address: '', propertyNotes: '' });
  // Standalone invoice (docs/15 P1.5) — not every bill starts from a job
  // (e.g. a maintenance plan, a materials-only charge); job.tsx's "Draft the
  // invoice" covers the job-attached case, this covers the rest.
  const [invoicing, setInvoicing] = useState(false);
  const [invTitle, setInvTitle] = useState('');
  const [invItems, setInvItems] = useState<DraftItem[]>([{ description: '', qty: '1', price: '', taxable: true }]);
  // The id list activity_log filters on. Empty until quotes/invoices/jobs
  // have loaded once — useSelect refetches automatically when its query
  // string changes, so the timeline fills in as each read lands.
  const activityIds = Array.from(new Set([
    id, ...estimates.rows.map((e) => e.id), ...invoices.rows.map((inv) => inv.id), ...jobs.rows.map((j) => j.id),
  ].filter((x): x is string => !!x)));
  const activity = useSelect<{ id: string; actor_role: string; action: string; description: string; created_at: string }>(
    'activity_log',
    activityIds.length ? `entity_id=in.(${activityIds.join(',')})&select=id,actor_role,action,description,created_at&order=created_at.desc&limit=50` : 'id=eq.__none__',
  );
  // O16: a "partially paid" tone on this list needs to know paid_cents per
  // invoice — techs can't read invoice_balance (role_money_read), so this
  // only fires for staff, same gate as the money actions elsewhere.
  const invoiceIds = invoices.rows.map((inv) => inv.id);
  const balances = useSelect<{ invoice_id: string; paid_cents: string | number }>(
    'invoice_balance',
    canQuote && invoiceIds.length ? `invoice_id=in.(${invoiceIds.join(',')})&select=invoice_id,paid_cents` : 'invoice_id=eq.__none__',
  );
  const paidCentsFor = (invoiceId: string): number => Number(balances.rows.find((b) => b.invoice_id === invoiceId)?.paid_cents ?? 0);

  const c = customers.rows[0];
  if (customers.loading && !c) return <Loading label="Loading customer…" />;
  if (!c) return <Empty message={customers.error ?? 'Customer not found.'} />;

  function startEdit() {
    setEdit({ phone: c.phone, email: c.email ?? '', address: c.address, propertyNotes: c.property_notes });
    setEditing(true);
  }

  async function saveEdit() {
    const ok = await cmd.run('customer.update', {
      customerId: c.id,
      patch: {
        phone: edit.phone.trim(),
        email: edit.email.trim() || null,
        address: edit.address.trim(),
        propertyNotes: edit.propertyNotes.trim(),
      },
    });
    if (ok) { setEditing(false); notify('Details saved.'); }
  }

  function toLineItems(): LineItemIn[] | null {
    const out: LineItemIn[] = [];
    for (const it of items) {
      if (!it.description.trim() && !it.price.trim()) continue; // blank row
      const unitCents = parseCents(it.price);
      const qty = parseInt(it.qty, 10);
      if (!it.description.trim() || unitCents === null || !Number.isInteger(qty) || qty <= 0) return null;
      out.push({ description: it.description.trim(), qty, unitCents, ...(it.taxable ? {} : { taxable: false }) });
    }
    return out.length > 0 ? out : null;
  }

  // One tap: a saved template opens (and fills) the same quote form below —
  // review, tweak, send, exactly like any other draft.
  function startFromTemplate(t: (typeof templates.rows)[number]) {
    setQuoting(true);
    setTitle(t.name);
    setTrade(t.trade);
    setItems(t.line_items.map((li) => ({ description: li.description, qty: String(li.qty), price: (li.unit_cents / 100).toFixed(2), taxable: true })));
    setDraftMsg(`Started from "${t.name}" — check the lines, tweak, send.`);
  }

  // The tech says or types what they found; the server matches the price
  // book (same matcher the lead quote-drafter uses) and fills the lines.
  async function draftLines() {
    if (!describe.trim()) return;
    const out = await cmd.run('estimate.draftFromWords', { words: describe.trim(), trade: trade.trim() });
    if (!out) return;
    if (out.lineItems.length === 0) {
      setDraftMsg('No price-book match yet — add the service under Price book, or write the lines below.');
      return;
    }
    setItems(out.lineItems.map((li) => ({ description: li.description, qty: String(li.qty), price: (li.unitCents / 100).toFixed(2), taxable: true })));
    setDraftMsg(`Drafted ${out.lineItems.length} line${out.lineItems.length === 1 ? '' : 's'} from your words — check them, tweak, send.`);
  }

  function toInvoiceLineItems(): LineItemIn[] | null {
    const out: LineItemIn[] = [];
    for (const it of invItems) {
      if (!it.description.trim() && !it.price.trim()) continue;
      const unitCents = parseCents(it.price);
      const qty = parseInt(it.qty, 10);
      if (!it.description.trim() || unitCents === null || !Number.isInteger(qty) || qty <= 0) return null;
      out.push({ description: it.description.trim(), qty, unitCents, ...(it.taxable ? {} : { taxable: false }) });
    }
    return out.length > 0 ? out : null;
  }

  async function createInvoice() {
    const lineItems = toInvoiceLineItems();
    if (!invTitle.trim() || !lineItems) return;
    const inv = await cmd.run('invoice.create', { customerId: c.id, title: invTitle.trim(), lineItems });
    if (inv) {
      setInvoicing(false);
      setInvTitle('');
      setInvItems([{ description: '', qty: '1', price: '', taxable: true }]);
      notify('Draft invoice created — review it, then send it to the customer.');
      router.push(`/invoice/${inv.id}`);
    }
  }

  async function createQuote() {
    const lineItems = toLineItems();
    if (!title.trim() || !trade.trim() || !lineItems) return;
    // Deposit at creation (docs/17 P1: it was edit-mode only). Blank = none; "$" and commas are fine.
    const depositCents = deposit.trim() ? parseCents(deposit) : undefined;
    if (deposit.trim() && depositCents === null) { notify('Deposit should be an amount like 250 or $1,000.'); return; }
    const est = await cmd.run('estimate.create', { customerId: c.id, title: title.trim(), trade: trade.trim(), lineItems, ...(depositCents ? { depositCents } : {}) });
    if (est) {
      setQuoting(false);
      setTitle('');
      setTrade('');
      setDeposit('');
      setItems([{ description: '', qty: '1', price: '', taxable: true }]);
      notify('Draft quote created — review it, then send it to the customer.');
      router.push(`/estimate/${est.id}`);
    }
  }

  return (
    <ScrollView contentContainerStyle={styles.screen}>
      {cmd.error ? <ErrorNote message={cmd.error} onRetry={cmd.clearError} /> : null}

      <Card>
        <Text style={styles.name}>{c.name}</Text>
        {!editing ? (
          <>
            <Text style={styles.meta}>{[c.phone, c.email].filter(Boolean).join(' · ')}</Text>
            {c.address ? <Text style={styles.meta}>{c.address}</Text> : null}
            {c.property_notes ? <Text style={styles.notes}>{c.property_notes}</Text> : null}
            {canQuote && <Button label="Edit details" variant="ghost" onPress={startEdit} />}
          </>
        ) : (
          <>
            <TextInput style={styles.input} value={edit.phone} onChangeText={(t) => setEdit((x) => ({ ...x, phone: t }))} keyboardType="phone-pad" placeholder="Phone" placeholderTextColor={Colors.gray} accessibilityLabel="Customer phone" />
            <TextInput style={styles.input} value={edit.email} onChangeText={(t) => setEdit((x) => ({ ...x, email: t }))} autoCapitalize="none" keyboardType="email-address" placeholder="Email" placeholderTextColor={Colors.gray} accessibilityLabel="Customer email" />
            <TextInput style={styles.input} value={edit.address} onChangeText={(t) => setEdit((x) => ({ ...x, address: t }))} placeholder="Address" placeholderTextColor={Colors.gray} accessibilityLabel="Customer address" />
            <TextInput style={styles.input} value={edit.propertyNotes} onChangeText={(t) => setEdit((x) => ({ ...x, propertyNotes: t }))} multiline placeholder="Property notes (gate codes, pets, access…)" placeholderTextColor={Colors.gray} accessibilityLabel="Property notes" />
            <Button label={cmd.busy ? 'Saving…' : 'Save details'} onPress={saveEdit} disabled={cmd.busy || !edit.phone.trim()} />
            <Button label="Cancel" variant="ghost" onPress={() => setEditing(false)} />
          </>
        )}
      </Card>

      {canQuote && (
        <Button label={quoting ? 'Cancel' : '+ New quote'} variant={quoting ? 'ghost' : 'primary'} onPress={() => setQuoting((v) => !v)} />
      )}
      {canQuote && !quoting && templates.rows.length > 0 && (
        <View style={styles.templateRow}>
          {templates.rows.map((t) => (
            <Button key={t.id} label={t.name} variant="ghost" onPress={() => startFromTemplate(t)} />
          ))}
        </View>
      )}
      {quoting && (
        <Card>
          <TextInput style={styles.input} placeholder="Title (e.g. Water heater replacement)" placeholderTextColor={Colors.gray} value={title} onChangeText={setTitle} accessibilityLabel="Quote title" />
          <TextInput style={styles.input} placeholder="Trade (HVAC, Plumbing…)" placeholderTextColor={Colors.gray} value={trade} onChangeText={setTrade} accessibilityLabel="Quote trade" />
          <TextInput style={styles.input} placeholder="Deposit on approval ($ — optional)" placeholderTextColor={Colors.gray} keyboardType="decimal-pad" value={deposit} onChangeText={setDeposit} accessibilityLabel="Quote deposit" />
          <TextInput
            style={[styles.input, styles.describe]}
            placeholder="Describe the job in your own words — e.g. 'water heater is shot, needs a flush and a drain snake'"
            placeholderTextColor={Colors.gray}
            value={describe}
            onChangeText={setDescribe}
            multiline
            accessibilityLabel="Describe the job"
          />
          <Button label={cmd.busy ? 'Working…' : 'Draft the lines'} variant="ghost" onPress={() => void draftLines()} disabled={cmd.busy || !describe.trim()} />
          {draftMsg ? <Text style={styles.draftMsg}>{draftMsg}</Text> : null}
          {items.map((it, i) => (
            <View key={i}>
              <View style={styles.itemRow}>
                <TextInput style={[styles.input, { flex: 2, minWidth: 0, marginBottom: 0 }]} placeholder="Line item" placeholderTextColor={Colors.gray} value={it.description} onChangeText={(t) => setItems((arr) => arr.map((x, j) => (j === i ? { ...x, description: t } : x)))} accessibilityLabel={`Item ${i + 1} description`} />
                <TextInput style={[styles.input, styles.small]} placeholder="Qty" placeholderTextColor={Colors.gray} keyboardType="number-pad" value={it.qty} onChangeText={(t) => setItems((arr) => arr.map((x, j) => (j === i ? { ...x, qty: t } : x)))} accessibilityLabel={`Item ${i + 1} quantity`} />
                <TextInput style={[styles.input, styles.small]} placeholder="$ each" placeholderTextColor={Colors.gray} keyboardType="decimal-pad" value={it.price} onChangeText={(t) => setItems((arr) => arr.map((x, j) => (j === i ? { ...x, price: t } : x)))} accessibilityLabel={`Item ${i + 1} unit price`} />
              </View>
              <Button label={it.taxable ? 'Taxable' : 'Tax-exempt'} variant="ghost" onPress={() => setItems((arr) => arr.map((x, j) => (j === i ? { ...x, taxable: !x.taxable } : x)))} />
            </View>
          ))}
          <Button label="+ Add line" variant="ghost" onPress={() => setItems((arr) => [...arr, { description: '', qty: '1', price: '', taxable: true }])} />
          <Button label={cmd.busy ? 'Creating…' : 'Create draft quote'} onPress={createQuote} disabled={cmd.busy || !title.trim() || !trade.trim() || !toLineItems()} />
        </Card>
      )}

      {session.actor?.role !== 'technician' ? (
        <Button label="Message" variant="secondary" onPress={() => router.push(`/thread?customerId=${encodeURIComponent(c.id)}` as never)} />
      ) : null}

      <SectionLabel>Customer portal</SectionLabel>
      <Card>
        <Text style={{ color: Colors.slate }}>
          {c.name.split(' ')[0]}'s own page — every quote and invoice, one tap to approve or pay. Texted automatically when you added them; grab it again any time.
        </Text>
        <Button
          label={cmd.busy ? 'Working…' : portalUrl ? 'Get a fresh portal link' : "Get the portal link"}
          variant="secondary"
          onPress={() => { void cmd.run('customer.portalLink', { customerId: c.id }).then((r) => { if (r) setPortalUrl(r.url ?? null); }); }}
          disabled={cmd.busy}
        />
        {portalUrl ? <Text selectable style={styles.portalUrl}>{portalUrl}</Text> : null}
        {session.actor?.role !== 'technician' ? (
          confirmRevoke ? (
            <>
              <Text style={{ color: Colors.slate, marginTop: Spacing.sm }}>
                Every link {c.name.split(' ')[0]} has — portal, quotes, invoices, visit summaries — stops working right away. Use this if a link was forwarded to the wrong person. You can send fresh ones after.
              </Text>
              <Button
                label={cmd.busy ? 'Working…' : 'Turn them all off'}
                variant="danger"
                onPress={() => {
                  void cmd.run('customer.revokeLinks', { customerId: c.id }).then((r) => {
                    setConfirmRevoke(false);
                    if (r) { setPortalUrl(null); notify(`Done — every link ${c.name.split(' ')[0]} had is off. Get a fresh portal link above to send a new one.`); }
                  });
                }}
                disabled={cmd.busy}
              />
              <Button label="Keep them" variant="ghost" onPress={() => setConfirmRevoke(false)} />
            </>
          ) : (
            <Button label="Turn off sent links" variant="ghost" onPress={() => setConfirmRevoke(true)} />
          )
        ) : null}
      </Card>

      {canQuote && (
        <>
          <SectionLabel>Maintenance plan</SectionLabel>
          <Card>
            {plans.rows.length === 0 && !planning ? (
              <Text style={{ color: Colors.slate }}>
                Put {c.name.split(' ')[0]} on a recurring plan — each visit's job appears on the board automatically and your assistant staffs it.
              </Text>
            ) : null}
            {plans.rows.map((p) => (
              <View key={p.id} style={styles.listRow}>
                <View style={{ flex: 1 }}>
                  <Text style={styles.rowTitle}>{p.name}</Text>
                  <Text style={styles.meta}>every {p.cadence_months} mo · {fmtCents(p.visit_price_cents)}/visit · next {String(p.next_visit_on).slice(0, 10)}</Text>
                </View>
                <Button label="End" variant="ghost" onPress={() => { void cmd.run('plan.cancel', { planId: p.id }).then(() => plans.refresh()); }} disabled={cmd.busy} />
              </View>
            ))}
            {planning ? (
              <>
                <TextInput style={styles.input} value={planName} onChangeText={setPlanName} placeholder="Plan name (e.g. Seasonal tune-up)" placeholderTextColor={Colors.gray} accessibilityLabel="Plan name" />
                <View style={{ flexDirection: 'row', gap: Spacing.sm }}>
                  <TextInput style={[styles.input, { flex: 1 }]} value={planMonths} onChangeText={setPlanMonths} keyboardType="number-pad" placeholder="Every N months" placeholderTextColor={Colors.gray} accessibilityLabel="Cadence in months" />
                  <TextInput style={[styles.input, { flex: 1 }]} value={planPrice} onChangeText={setPlanPrice} keyboardType="decimal-pad" placeholder="$ per visit" placeholderTextColor={Colors.gray} accessibilityLabel="Price per visit" />
                </View>
                <Button
                  label={cmd.busy ? 'Saving…' : 'Start the plan'}
                  onPress={() => {
                    const cents = parseCents(planPrice);
                    const months = parseInt(planMonths, 10);
                    if (!planName.trim() || cents === null || !Number.isInteger(months)) return;
                    void cmd.run('plan.create', {
                      customerId: c.id, name: planName.trim(), cadenceMonths: months,
                      lineItems: [{ description: planName.trim(), qty: 1, unitCents: cents }],
                    }).then((r) => { if (r) { setPlanning(false); setPlanName(''); setPlanPrice(''); plans.refresh(); notify('Plan started — the first visit lands on the board a week before it\'s due.'); } });
                  }}
                  disabled={cmd.busy || !planName.trim() || !planPrice.trim()}
                />
                <Button label="Never mind" variant="ghost" onPress={() => setPlanning(false)} />
              </>
            ) : (
              <Button label="+ New plan" variant="secondary" onPress={() => setPlanning(true)} />
            )}
          </Card>
        </>
      )}

      <SectionLabel>{`Quotes · ${estimates.rows.length}`}</SectionLabel>
      {estimates.rows.length === 0 ? (
        <Empty message="No quotes yet." />
      ) : (
        <Card style={{ paddingVertical: Spacing.xs }}>
          {estimates.rows.map((e, i) => (
            <View key={e.id} style={[styles.listRow, i < estimates.rows.length - 1 && styles.rowBorder]}>
              <View style={{ flex: 1 }}>
                <Text style={styles.rowTitle} accessibilityRole="link" onPress={() => router.push(`/estimate/${e.id}`)}>{e.title}</Text>
                <Text style={styles.meta}>{fmtCents(e.total_cents)} · {e.trade}</Text>
              </View>
              <Badge label={e.status} tone={EST_TONE[e.status]} />
            </View>
          ))}
        </Card>
      )}

      <SectionLabel>{`Invoices · ${invoices.rows.length}`}</SectionLabel>
      {canQuote && (
        <Button label={invoicing ? 'Cancel' : '+ New invoice'} variant={invoicing ? 'ghost' : 'secondary'} onPress={() => setInvoicing((v) => !v)} />
      )}
      {invoicing && (
        <Card>
          <Text style={styles.hint}>For a charge that isn't tied to a job (a maintenance plan, materials-only) — a job's own invoice drafts from "Draft the invoice" on the job.</Text>
          <TextInput style={styles.input} placeholder="Title (e.g. Spring maintenance plan)" placeholderTextColor={Colors.gray} value={invTitle} onChangeText={setInvTitle} accessibilityLabel="Invoice title" />
          {invItems.map((it, i) => (
            <View key={i}>
              <View style={styles.itemRow}>
                <TextInput style={[styles.input, { flex: 2, minWidth: 0, marginBottom: 0 }]} placeholder="Line item" placeholderTextColor={Colors.gray} value={it.description} onChangeText={(t) => setInvItems((arr) => arr.map((x, j) => (j === i ? { ...x, description: t } : x)))} accessibilityLabel={`Invoice item ${i + 1} description`} />
                <TextInput style={[styles.input, styles.small]} placeholder="Qty" placeholderTextColor={Colors.gray} keyboardType="number-pad" value={it.qty} onChangeText={(t) => setInvItems((arr) => arr.map((x, j) => (j === i ? { ...x, qty: t } : x)))} accessibilityLabel={`Invoice item ${i + 1} quantity`} />
                <TextInput style={[styles.input, styles.small]} placeholder="$ each" placeholderTextColor={Colors.gray} keyboardType="decimal-pad" value={it.price} onChangeText={(t) => setInvItems((arr) => arr.map((x, j) => (j === i ? { ...x, price: t } : x)))} accessibilityLabel={`Invoice item ${i + 1} unit price`} />
              </View>
              <Button label={it.taxable ? 'Taxable' : 'Tax-exempt'} variant="ghost" onPress={() => setInvItems((arr) => arr.map((x, j) => (j === i ? { ...x, taxable: !x.taxable } : x)))} />
            </View>
          ))}
          <Button label="+ Add line" variant="ghost" onPress={() => setInvItems((arr) => [...arr, { description: '', qty: '1', price: '', taxable: true }])} />
          <Button label={cmd.busy ? 'Creating…' : 'Create draft invoice'} onPress={createInvoice} disabled={cmd.busy || !invTitle.trim() || !toInvoiceLineItems()} />
        </Card>
      )}
      {invoices.rows.length === 0 ? (
        <Empty message="No invoices yet." />
      ) : (
        <Card style={{ paddingVertical: Spacing.xs }}>
          {invoices.rows.map((inv, i) => {
            const isPartiallyPaid = (inv.status === 'sent' || inv.status === 'overdue') && paidCentsFor(inv.id) > 0;
            return (
              <View key={inv.id} style={[styles.listRow, i < invoices.rows.length - 1 && styles.rowBorder]}>
                <View style={{ flex: 1 }}>
                  <Text style={styles.rowTitle} accessibilityRole="link" onPress={() => router.push(`/invoice/${inv.id}`)}>{inv.title}</Text>
                  <Text style={styles.meta}>{fmtCents(inv.amount_cents)}{inv.due_on ? ` · due ${fmtDay(inv.due_on)}` : ''}</Text>
                </View>
                <Badge label={isPartiallyPaid ? 'partially paid' : inv.status} tone={isPartiallyPaid ? 'info' : INV_TONE[inv.status]} />
              </View>
            );
          })}
        </Card>
      )}

      <SectionLabel>Timeline</SectionLabel>
      {activity.loading && activity.rows.length === 0 ? (
        <Loading label="Loading the timeline…" />
      ) : activity.rows.length === 0 ? (
        <Empty message="Nothing yet — quotes sent, jobs done, and payments will show up here." />
      ) : (
        <Card style={{ paddingVertical: Spacing.xs }}>
          {activity.rows.map((a, i) => (
            <View key={a.id} style={[styles.listRow, i < activity.rows.length - 1 && styles.rowBorder]}>
              <View style={{ flex: 1 }}>
                <Text style={styles.rowTitle}>{a.description}</Text>
                <Text style={styles.meta}>{fmtDay(a.created_at)} · {new Date(a.created_at).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}</Text>
              </View>
              <Badge label={a.action.replace(/_/g, ' ')} tone={a.actor_role === 'system' ? 'info' : 'success'} />
            </View>
          ))}
        </Card>
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  templateRow: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.xs, marginTop: Spacing.xs },
  portalUrl: { color: Colors.info, marginTop: Spacing.sm, fontSize: FontSizes.sm },
  describe: { minHeight: 56, textAlignVertical: 'top' },
  draftMsg: { fontSize: FontSizes.xs, color: Colors.slate, fontWeight: '700', marginBottom: Spacing.sm },
  screen: { padding: Spacing.lg, paddingBottom: Spacing.xxxl },
  name: { fontSize: FontSizes.xl, fontWeight: '900', color: Colors.ink },
  meta: { fontSize: FontSizes.xs, color: Colors.slate, marginTop: 2 },
  notes: { fontSize: FontSizes.sm, color: Colors.ink, marginTop: Spacing.sm, fontStyle: 'italic' },
  input: {
    borderWidth: 1, borderColor: Colors.line, borderRadius: Radius.md, paddingHorizontal: Spacing.md,
    paddingVertical: 9, fontSize: FontSizes.sm, color: Colors.ink, backgroundColor: Colors.paper, marginBottom: Spacing.sm,
  },
  // minWidth 0: RN-web inputs have an intrinsic ~20ch width, so three in a row overflowed a 390px phone.
  small: { flex: 1, minWidth: 0, marginBottom: 0 },
  itemRow: { flexDirection: 'row', gap: Spacing.xs, marginBottom: Spacing.sm },
  listRow: { flexDirection: 'row', alignItems: 'center', gap: Spacing.sm, paddingVertical: Spacing.sm, paddingHorizontal: Spacing.xs },
  rowBorder: { borderBottomWidth: 1, borderBottomColor: Colors.line },
  rowTitle: { fontSize: FontSizes.sm, fontWeight: '800', color: Colors.info },
  hint: { fontSize: FontSizes.xs, color: Colors.slate, marginBottom: Spacing.sm, lineHeight: 17 },
});

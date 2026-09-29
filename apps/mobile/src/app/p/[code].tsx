// The customer PORTAL — /p/[code], the persistent "my stuff with this
// business" page texted when the customer is created. No sign-in: the signed,
// long-lived code in the URL is the authorization.
//
// Prototype parity (field-os customer seat: Home · Service · Payments ·
// Messages), in one page with four tabs:
//   Home      what needs you, your next visit, balance, your plan, contact
//   Visits    ask for service, quotes, upcoming (crew + window, reschedule,
//             note for the crew), past visits (summary), property access
//   Payments  balance due, to pay, receipts
//   Messages  the thread with the business
// Every customer action posts to the share function with the portal code and
// becomes a message on the office's thread (triaged by the agent) — nothing
// here moves a job or money. Rows open their own /s page (approve, pay,
// receipt, visit summary) with a fresh per-document code.
//
// Degrades cleanly: if the share function predates the portal extras
// (no `visits` in the payload), only the document list renders.
import { useLocalSearchParams, useRouter } from 'expo-router';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Image, Linking, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';

import { customerStatus } from '@/lib/customer-status';
import { fmtDay, fmtVisitWhen } from '@/lib/dates';
import { SUPABASE_URL } from '@/lib/config';
import { fmtCents } from '@/lib/money';
import { Colors, FontSizes, Radius, Spacing } from '@/lib/theme';
import { Badge, Button, Card } from '@/lib/ui';

interface PortalDoc {
  kind: 'estimate' | 'invoice' | 'job_change';
  id: string;
  title: string;
  status: string;
  totalCents: number;
  date: string | null;
  code: string;
}
interface PortalVisit {
  id: string; title: string; status: string; startAt: string | null; endAt: string | null;
  address: string; techs: string[]; summaryCode: string | null;
  /** O23: past visits only — staff-marked customer-visible photos, signed per render. */
  photos?: { url: string; caption: string | null }[];
}
interface PortalPlan { name: string; cadenceMonths: number; nextVisitOn: string; visitPriceCents: number; status: string }
interface PortalMessage { id: string; from: 'you' | 'business'; body: string; at: string }
/** O23: invoice history with what's left on each (0029/0031 balances) — richer than the flat `docs` row. */
interface PortalInvoice {
  id: string; title: string; status: string; issuedOn: string | null; dueOn: string | null;
  totalCents: number; paidCents: number; balanceCents: number; code: string;
}
interface PortalView {
  businessName: string;
  customerName: string;
  docs: PortalDoc[];
  // Portal extras (share function ≥ portal.ts). Optional so an older backend still renders.
  business?: { phone: string; siteSlug: string | null };
  customer?: { address: string; accessNotes: string };
  balanceDueCents?: number;
  invoices?: PortalInvoice[];
  visits?: { upcoming: PortalVisit[]; past: PortalVisit[] };
  plans?: PortalPlan[];
  messages?: PortalMessage[];
}

type Tab = 'home' | 'visits' | 'payments' | 'messages';
const TABS: { key: Tab; label: string }[] = [
  { key: 'home', label: 'Home' },
  { key: 'visits', label: 'Visits' },
  { key: 'payments', label: 'Payments' },
  { key: 'messages', label: 'Messages' },
];

const KIND_LABEL = { estimate: 'Quote', invoice: 'Invoice', job_change: 'Added work' } as const;
const toneFor = (status: string): 'info' | 'success' | 'warning' | 'danger' =>
  status === 'paid' || status === 'approved' ? 'success'
  : status === 'sent' || status === 'needs your OK' ? 'warning'
  : status === 'overdue' || status === 'declined' ? 'danger' : 'info';
const needsYou = (d: PortalDoc) => d.kind === 'job_change' || d.status === 'sent' || d.status === 'overdue';
const firstName = (n: string) => n.split(' ')[0];
const crewLine = (v: PortalVisit) =>
  v.techs.length === 0 ? "A technician hasn't been assigned yet"
  : v.techs.length === 1 ? `${v.techs[0]} is assigned`
  : `${firstName(v.techs[0])} + ${v.techs.length - 1} more`;
const digits = (p: string) => p.replace(/[^\d+]/g, '');
const planCadence = (m: number) => (m === 12 ? 'Yearly' : m === 6 ? 'Every 6 months' : m === 3 ? 'Every 3 months' : m === 1 ? 'Monthly' : `Every ${m} months`);
const RESCHEDULE_CHOICES = ['Earlier this week', 'Later this week', 'Next week', 'Mornings are better', 'Afternoons are better'];

export default function CustomerPortalPage() {
  const { code } = useLocalSearchParams<{ code: string }>();
  const router = useRouter();
  const [view, setView] = useState<PortalView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>('home');
  const [toast, setToast] = useState<{ text: string; bad?: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const scroller = useRef<ScrollView>(null);

  const endpoint = `${SUPABASE_URL}/functions/v1/share/${code ?? ''}`;
  const load = useCallback(async () => {
    try {
      const res = await fetch(endpoint, { headers: { accept: 'application/json' } });
      const body = await res.json().catch(() => null);
      if (!res.ok || !body?.portal) throw new Error('This link is not valid or has expired. Ask the business to send a fresh one.');
      setView(body.portal as PortalView);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load this page.');
    }
  }, [endpoint]);
  useEffect(() => { void load(); }, [load]);
  // Replies arrive while the customer is reading the thread.
  useEffect(() => {
    if (tab !== 'messages') return undefined;
    const t = setInterval(() => { void load(); }, 20_000);
    return () => clearInterval(t);
  }, [tab, load]);

  /** Posts one customer action; resolves true on success. */
  const act = useCallback(async (payload: Record<string, unknown>): Promise<boolean> => {
    setBusy(true);
    try {
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { accept: 'application/json', 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const body = await res.json().catch(() => null);
      if (!res.ok || !body?.ok) throw new Error(body?.message ? capitalize(body.message) : 'That did not go through — try again.');
      if (body.portal) setView(body.portal as PortalView);
      setToast({ text: body.message ?? 'Sent.' });
      return true;
    } catch (e) {
      setToast({ text: e instanceof Error ? e.message : 'That did not go through — try again.', bad: true });
      return false;
    } finally {
      setBusy(false);
    }
  }, [endpoint]);
  useEffect(() => {
    if (!toast) return undefined;
    const t = setTimeout(() => setToast(null), 5000);
    return () => clearTimeout(t);
  }, [toast]);

  if (error) {
    return (
      <View style={[styles.screen, styles.center]}>
        <Text style={styles.oopsTitle}>Hmm.</Text>
        <Text style={styles.oopsBody}>{error}</Text>
      </View>
    );
  }
  if (!view) {
    return (
      <View style={[styles.screen, styles.center]}>
        <ActivityIndicator color={Colors.accent} />
      </View>
    );
  }

  const full = view.visits !== undefined;
  const go = (t: Tab) => { setTab(t); scroller.current?.scrollTo({ y: 0, animated: false }); };
  const open = (c: string) => router.push(`/s/${c}` as never);
  const ctx: TabCtx = { view, open, act, busy, go };

  return (
    <View style={styles.screen}>
      <ScrollView ref={scroller} style={styles.screen} contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled">
        <Text style={styles.brand}>{view.businessName}</Text>
        <Text style={styles.hello}>Hi {firstName(view.customerName)} — everything with {view.businessName}, in one place.</Text>

        {full && (
          <View style={styles.tabs} accessibilityRole="tablist">
            {TABS.map((t) => (
              <Pressable
                key={t.key}
                onPress={() => go(t.key)}
                accessibilityRole="tab"
                accessibilityState={{ selected: tab === t.key }}
                style={[styles.tab, tab === t.key && styles.tabOn]}
              >
                <Text style={[styles.tabText, tab === t.key && styles.tabTextOn]}>{t.label}</Text>
              </Pressable>
            ))}
          </View>
        )}

        {!full || tab === 'home' ? <HomeTab {...ctx} /> : null}
        {full && tab === 'visits' ? <VisitsTab {...ctx} /> : null}
        {full && tab === 'payments' ? <PaymentsTab {...ctx} /> : null}
        {full && tab === 'messages' ? <MessagesTab {...ctx} /> : null}

        <Text style={styles.footer}>Sent with Payrocket</Text>
      </ScrollView>
      {toast && (
        <View style={[styles.toast, toast.bad && { backgroundColor: Colors.danger }]} accessibilityRole="alert" accessibilityLiveRegion="polite">
          <Text style={styles.toastText}>{toast.text}</Text>
        </View>
      )}
    </View>
  );
}

function capitalize(s: string): string { return s.charAt(0).toUpperCase() + s.slice(1); }

interface TabCtx {
  view: PortalView;
  open: (code: string) => void;
  act: (payload: Record<string, unknown>) => Promise<boolean>;
  busy: boolean;
  go: (t: Tab) => void;
}

function DocRow({ d, open }: { d: PortalDoc; open: (c: string) => void }) {
  return (
    <Pressable
      accessibilityRole="link"
      accessibilityLabel={`${KIND_LABEL[d.kind]}: ${d.title}, ${fmtCents(d.totalCents)}, ${customerStatus(d.kind, d.status)}`}
      onPress={() => open(d.code)}
      style={({ pressed }) => [styles.row, pressed && { backgroundColor: Colors.paper }]}
    >
      <View style={styles.rowMain}>
        <Text style={styles.rowKind}>{KIND_LABEL[d.kind]}{d.date ? ` · ${fmtDay(d.date)}` : ''}</Text>
        <Text style={styles.rowTitle} numberOfLines={1}>{d.kind === 'job_change' ? d.title.replace(/^Added work:\s*/, '') : d.title}</Text>
      </View>
      <View style={styles.rowRight}>
        <Text style={styles.amt}>{fmtCents(d.totalCents)}</Text>
        <Badge label={customerStatus(d.kind, d.status)} tone={toneFor(d.status)} />
      </View>
    </Pressable>
  );
}

function Label({ children }: { children: React.ReactNode }) {
  return <Text style={styles.sectionLabel} accessibilityRole="header">{children}</Text>;
}

function ContactBar({ view, go }: { view: PortalView; go: (t: Tab) => void }) {
  const phone = view.business?.phone ? digits(view.business.phone) : '';
  return (
    <View style={styles.contact}>
      {phone ? <Chip icon="Call" onPress={() => void Linking.openURL(`tel:${phone}`)} label={`Call ${view.businessName}`} /> : null}
      {phone ? <Chip icon="Text" onPress={() => void Linking.openURL(`sms:${phone}`)} label={`Text ${view.businessName}`} /> : null}
      <Chip icon="Message" onPress={() => go('messages')} label="Message the office" />
    </View>
  );
}

function Chip({ icon, label, onPress }: { icon: string; label: string; onPress: () => void }) {
  return (
    <Pressable onPress={onPress} accessibilityRole="button" accessibilityLabel={label} style={({ pressed }) => [styles.chip, pressed && { opacity: 0.7 }]}>
      <Text style={styles.chipText}>{icon}</Text>
    </Pressable>
  );
}

function HomeTab({ view, open, go, act, busy }: TabCtx) {
  const waiting = view.docs.filter(needsYou);
  const rest = view.docs.filter((d) => !needsYou(d));
  const next = view.visits?.upcoming[0];
  const due = view.balanceDueCents ?? 0;
  const plan = view.plans?.[0];
  const full = view.visits !== undefined;

  return (
    <>
      {full && <ContactBar view={view} go={go} />}

      {waiting.length > 0 ? (
        <>
          <Label>Waiting on you</Label>
          <Card>{waiting.map((d) => <DocRow key={`${d.kind}-${d.id}`} d={d} open={open} />)}</Card>
        </>
      ) : full ? (
        <Card style={styles.allClear}><Text style={styles.allClearText}>You're all caught up — nothing needs you right now.</Text></Card>
      ) : null}

      {next && (
        <>
          <Label>Your next visit</Label>
          <VisitCard v={next} act={act} busy={busy} />
        </>
      )}

      {full && due > 0 && (
        <>
          <Label>Balance</Label>
          <Pressable onPress={() => go('payments')} accessibilityRole="link" accessibilityLabel={`Balance due ${fmtCents(due)}. See payments`}>
            <Card style={styles.balanceCard}>
              <Text style={styles.balanceLabel}>Balance due</Text>
              <Text style={styles.balanceAmt}>{fmtCents(due)}</Text>
              <Text style={styles.linkText}>See what's due →</Text>
            </Card>
          </Pressable>
        </>
      )}

      {plan && (
        <>
          <Label>Your plan</Label>
          <Card>
            <Text style={styles.rowTitle}>{plan.name}</Text>
            <Text style={styles.muted}>{planCadence(plan.cadenceMonths)} · next visit {fmtDay(plan.nextVisitOn)} · {fmtCents(plan.visitPriceCents)} per visit</Text>
            {plan.status === 'paused' && <Text style={styles.muted}>Paused for now.</Text>}
          </Card>
        </>
      )}

      {full && (
        <Card style={styles.cta}>
          <Text style={styles.rowTitle}>Need something fixed?</Text>
          <Text style={styles.muted}>Tell us what's going on and we'll get back to you with a time or a quote.</Text>
          <View style={{ marginTop: Spacing.sm }}><Button label="Ask for service" onPress={() => go('visits')} /></View>
        </Card>
      )}

      {!full && view.docs.length === 0 && (
        <Card><Text style={styles.muted}>Nothing here yet — your quotes and invoices will show up as they're sent.</Text></Card>
      )}
      {!full && rest.length > 0 && (
        <>
          <Label>History</Label>
          <Card>{rest.map((d) => <DocRow key={`${d.kind}-${d.id}`} d={d} open={open} />)}</Card>
        </>
      )}
    </>
  );
}

function VisitCard({ v, act, busy }: { v: PortalVisit; act: TabCtx['act']; busy: boolean }) {
  const [mode, setMode] = useState<'none' | 'note' | 'reschedule'>('none');
  const [text, setText] = useState('');
  const canReschedule = v.status === 'scheduled' || v.status === 'unscheduled';
  const submit = async () => {
    const ok = mode === 'note'
      ? await act({ action: 'message', jobId: v.id, body: text })
      : await act({ action: 'reschedule', jobId: v.id, when: text });
    if (ok) { setMode('none'); setText(''); }
  };
  return (
    <Card style={v.status === 'en_route' ? styles.enRoute : undefined}>
      <View style={styles.visitTop}>
        <Text style={styles.visitWhen}>{fmtVisitWhen(v.startAt, v.endAt)}</Text>
        {v.status !== 'scheduled' && <Badge label={v.status} tone={v.status === 'en_route' || v.status === 'in_progress' ? 'success' : 'info'} />}
      </View>
      <Text style={styles.rowTitle}>{v.title}</Text>
      {v.address ? <Text style={styles.muted}>{v.address}</Text> : null}
      <Text style={[styles.muted, { marginTop: Spacing.xs }]}>{crewLine(v)}{v.status === 'en_route' ? ' · on the way' : ''}</Text>
      {!v.startAt && <Text style={styles.muted}>We'll text you a time window.</Text>}

      {mode === 'none' ? (
        <View style={styles.btnRow}>
          <Pressable style={styles.smallBtn} onPress={() => setMode('note')} accessibilityRole="button" accessibilityLabel={`Add a note for the crew about ${v.title}`}>
            <Text style={styles.smallBtnText}>Note for the crew</Text>
          </Pressable>
          {canReschedule && (
            <Pressable style={styles.smallBtn} onPress={() => setMode('reschedule')} accessibilityRole="button" accessibilityLabel={`Ask to reschedule ${v.title}`}>
              <Text style={styles.smallBtnText}>Reschedule</Text>
            </Pressable>
          )}
        </View>
      ) : (
        <View style={{ marginTop: Spacing.sm }}>
          <Text style={styles.fieldLabel}>{mode === 'note' ? 'Anything the crew should know?' : 'When works better for you?'}</Text>
          {mode === 'reschedule' && (
            <View style={styles.choiceRow}>
              {RESCHEDULE_CHOICES.map((c) => (
                <Pressable key={c} onPress={() => setText(c)} accessibilityRole="button" style={[styles.choice, text === c && styles.choiceOn]}>
                  <Text style={[styles.choiceText, text === c && { color: Colors.white }]}>{c}</Text>
                </Pressable>
              ))}
            </View>
          )}
          <TextInput
            value={text}
            onChangeText={setText}
            placeholder={mode === 'note' ? 'e.g. The side gate sticks; the dog is friendly' : 'Or type a day and time'}
            placeholderTextColor={Colors.gray}
            accessibilityLabel={mode === 'note' ? 'Note for the crew' : 'Preferred time'}
            multiline
            maxLength={1000}
            style={styles.input}
          />
          {mode === 'reschedule' && <Text style={styles.hint}>Your visit stays as is until we confirm a new time.</Text>}
          <View style={styles.btnRow}>
            <Button label={mode === 'note' ? 'Send to the crew' : 'Ask to reschedule'} onPress={() => void submit()} disabled={busy || !text.trim()} />
            <Button label="Cancel" variant="ghost" onPress={() => { setMode('none'); setText(''); }} />
          </View>
        </View>
      )}
    </Card>
  );
}

function VisitsTab({ view, open, act, busy }: TabCtx) {
  const [what, setWhat] = useState('');
  const [since, setSince] = useState('');
  const [notes, setNotes] = useState(view.customer?.accessNotes ?? '');
  const quotes = view.docs.filter((d) => d.kind === 'estimate' || d.kind === 'job_change');
  const upcoming = view.visits?.upcoming ?? [];
  const past = view.visits?.past ?? [];
  const notesDirty = notes.trim() !== (view.customer?.accessNotes ?? '').trim();

  const sendRequest = async () => {
    if (await act({ action: 'request', what, since })) { setWhat(''); setSince(''); }
  };

  return (
    <>
      <Label>Ask for service</Label>
      <Card>
        <Text style={styles.fieldLabel}>What do you need help with?</Text>
        <TextInput value={what} onChangeText={setWhat} multiline maxLength={1000} style={styles.input}
          placeholder="e.g. The AC is blowing warm air" placeholderTextColor={Colors.gray} accessibilityLabel="What do you need help with?" />
        <Text style={styles.fieldLabel}>When did it start? (optional)</Text>
        <TextInput value={since} onChangeText={setSince} maxLength={120} style={[styles.input, { minHeight: 0 }]}
          placeholder="e.g. Yesterday evening" placeholderTextColor={Colors.gray} accessibilityLabel="When did it start?" />
        <View style={{ marginTop: Spacing.sm }}><Button label="Send request" onPress={() => void sendRequest()} disabled={busy || !what.trim()} /></View>
      </Card>

      <Label>Quotes</Label>
      {quotes.length === 0 ? (
        <Card><Text style={styles.muted}>No quotes yet. Nothing is scheduled until you accept one.</Text></Card>
      ) : (
        <Card>{quotes.map((d) => <DocRow key={`${d.kind}-${d.id}`} d={d} open={open} />)}</Card>
      )}

      <Label>Upcoming</Label>
      {upcoming.length === 0
        ? <Card><Text style={styles.muted}>Nothing scheduled right now.</Text></Card>
        : upcoming.map((v) => <View key={v.id} style={{ marginBottom: Spacing.sm }}><VisitCard v={v} act={act} busy={busy} /></View>)}

      <Label>Past visits</Label>
      {past.length === 0 ? (
        <Card><Text style={styles.muted}>No past visits yet.</Text></Card>
      ) : (
        <Card>
          {past.map((v, i) => (
            <View key={v.id} style={i < past.length - 1 ? styles.pastVisitBorder : undefined}>
              <Pressable onPress={() => v.summaryCode && open(v.summaryCode)} accessibilityRole="link"
                accessibilityLabel={`Visit summary: ${v.title}`} style={({ pressed }) => [styles.row, pressed && { backgroundColor: Colors.paper }]}>
                <View style={styles.rowMain}>
                  <Text style={styles.rowKind}>{fmtDay(v.endAt ?? v.startAt) || 'Visit'}{v.techs.length ? ` · ${v.techs.join(', ')}` : ''}</Text>
                  <Text style={styles.rowTitle} numberOfLines={1}>{v.title}</Text>
                </View>
                <Text style={styles.linkText}>Summary →</Text>
              </Pressable>
              {v.photos && v.photos.length > 0 ? (
                <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.photoStrip} contentContainerStyle={{ gap: Spacing.xs }}>
                  {v.photos.map((p, pi) => (
                    <Image key={pi} source={{ uri: p.url }} style={styles.photoThumb} accessibilityLabel={p.caption ?? `Photo from ${v.title}`} />
                  ))}
                </ScrollView>
              ) : null}
            </View>
          ))}
        </Card>
      )}

      <Label>Property access</Label>
      <Card>
        <Text style={styles.muted}>Gate codes, parking, pets — anything that helps the crew find and get into your place. Only the business sees this.</Text>
        <TextInput value={notes} onChangeText={setNotes} multiline maxLength={1000} style={[styles.input, { marginTop: Spacing.sm }]}
          placeholder="e.g. Gate code 4412#, park in the driveway" placeholderTextColor={Colors.gray} accessibilityLabel="Property access details" />
        <View style={{ marginTop: Spacing.sm }}>
          <Button label="Save" variant="secondary" onPress={() => void act({ action: 'access', notes })} disabled={busy || !notesDirty} />
        </View>
      </Card>
    </>
  );
}

/** O23: an invoice row with what's actually left on it — never just the total,
 * since a partial payment (S16) or a manual adjustment can leave a balance
 * well under the invoice total. Falls back to the flat DocRow when the
 * backend hasn't sent the richer `invoices` list. */
function InvoiceRow({ inv, open }: { inv: PortalInvoice; open: (c: string) => void }) {
  const open_ = inv.status === 'sent' || inv.status === 'overdue';
  const partial = open_ && inv.paidCents > 0;
  return (
    <Pressable
      accessibilityRole="link"
      accessibilityLabel={`Invoice: ${inv.title}, ${fmtCents(inv.balanceCents || inv.totalCents)}${partial ? ' balance' : ''}, ${customerStatus('invoice', inv.status)}`}
      onPress={() => open(inv.code)}
      style={({ pressed }) => [styles.row, pressed && { backgroundColor: Colors.paper }]}
    >
      <View style={styles.rowMain}>
        <Text style={styles.rowKind}>Invoice{inv.issuedOn ? ` · ${fmtDay(inv.issuedOn)}` : ''}</Text>
        <Text style={styles.rowTitle} numberOfLines={1}>{inv.title}</Text>
        {partial ? <Text style={styles.muted}>{fmtCents(inv.paidCents)} paid of {fmtCents(inv.totalCents)}</Text> : null}
      </View>
      <View style={styles.rowRight}>
        <Text style={styles.amt}>{fmtCents(open_ ? inv.balanceCents : inv.totalCents)}</Text>
        <Badge label={partial ? 'partially paid' : customerStatus('invoice', inv.status)} tone={partial ? 'info' : toneFor(inv.status)} />
      </View>
    </Pressable>
  );
}

function PaymentsTab({ view, open }: TabCtx) {
  const invoices = view.invoices;
  const toPay = invoices
    ? invoices.filter((i) => i.status === 'sent' || i.status === 'overdue')
    : view.docs.filter((d) => d.kind === 'invoice' && (d.status === 'sent' || d.status === 'overdue'));
  const paid = invoices
    ? invoices.filter((i) => i.status === 'paid')
    : view.docs.filter((d) => d.kind === 'invoice' && d.status === 'paid');
  const due = view.balanceDueCents ?? 0;
  return (
    <>
      <Card style={styles.balanceCard}>
        <Text style={styles.balanceLabel}>Balance due</Text>
        <Text style={styles.balanceAmt}>{fmtCents(due)}</Text>
        <Text style={styles.muted}>{due > 0 ? 'Open an invoice to see how to pay it.' : "You're all paid up — thank you!"}</Text>
      </Card>

      {toPay.length > 0 && (
        <>
          <Label>To pay</Label>
          <Card>
            {invoices
              ? (toPay as PortalInvoice[]).map((i) => <InvoiceRow key={i.id} inv={i} open={open} />)
              : (toPay as PortalDoc[]).map((d) => <DocRow key={d.id} d={d} open={open} />)}
          </Card>
        </>
      )}

      <Label>Receipts</Label>
      {paid.length === 0 ? (
        <Card><Text style={styles.muted}>No paid invoices yet.</Text></Card>
      ) : (
        <Card>
          {invoices
            ? (paid as PortalInvoice[]).map((i) => <InvoiceRow key={i.id} inv={i} open={open} />)
            : (paid as PortalDoc[]).map((d) => <DocRow key={d.id} d={d} open={open} />)}
        </Card>
      )}
    </>
  );
}

function MessagesTab({ view, act, busy }: TabCtx) {
  const [draft, setDraft] = useState('');
  const msgs = view.messages ?? [];
  const send = async () => {
    if (await act({ action: 'message', body: draft })) setDraft('');
  };
  return (
    <>
      <Card>
        {msgs.length === 0 ? (
          <Text style={styles.muted}>No messages yet — send the first one below. Texts you've sent {view.businessName} show up here too.</Text>
        ) : msgs.map((m) => (
          <View key={m.id} style={[styles.bubble, m.from === 'you' ? styles.mine : styles.theirs]}>
            <Text style={[styles.bubbleText, m.from === 'you' && { color: Colors.white }]}>{m.body}</Text>
            <Text style={[styles.bubbleMeta, m.from === 'you' && { color: 'rgba(255,255,255,0.8)' }]}>
              {m.from === 'you' ? 'You' : view.businessName} · {fmtDay(m.at)} {new Date(m.at).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}
            </Text>
          </View>
        ))}
      </Card>
      <View style={styles.composer}>
        <TextInput value={draft} onChangeText={setDraft} multiline maxLength={1000} style={[styles.input, { flex: 1, marginTop: 0 }]}
          placeholder={`Message ${view.businessName}`} placeholderTextColor={Colors.gray} accessibilityLabel="Your message" />
        <Button label="Send" onPress={() => void send()} disabled={busy || !draft.trim()} />
      </View>
    </>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: Colors.paper },
  body: { padding: Spacing.lg, paddingTop: Spacing.xl, paddingBottom: 80, maxWidth: 560, width: '100%', alignSelf: 'center' },
  center: { alignItems: 'center', justifyContent: 'center', padding: Spacing.xl },
  brand: { fontSize: FontSizes.xl, fontWeight: '800', color: Colors.navy },
  hello: { color: Colors.slate, marginTop: Spacing.xs, marginBottom: Spacing.md },
  tabs: { flexDirection: 'row', backgroundColor: Colors.white, borderRadius: Radius.pill, padding: 4, marginBottom: Spacing.sm, borderWidth: 1, borderColor: Colors.line },
  tab: { flex: 1, minHeight: 40, alignItems: 'center', justifyContent: 'center', borderRadius: Radius.pill },
  tabOn: { backgroundColor: Colors.navy },
  tabText: { fontSize: FontSizes.sm, fontWeight: '600', color: Colors.slate },
  tabTextOn: { color: Colors.white },
  sectionLabel: {
    fontSize: FontSizes.xs, fontWeight: '700', color: Colors.gray,
    textTransform: 'uppercase', letterSpacing: 0.8, marginBottom: Spacing.xs, marginTop: Spacing.lg,
  },
  contact: { flexDirection: 'row', gap: Spacing.sm, marginTop: Spacing.xs },
  chip: { flex: 1, minHeight: 44, alignItems: 'center', justifyContent: 'center', borderRadius: Radius.md, backgroundColor: Colors.white, borderWidth: 1, borderColor: Colors.line },
  chipText: { fontWeight: '700', color: Colors.navy },
  row: { flexDirection: 'row', alignItems: 'center', gap: Spacing.md, paddingVertical: Spacing.sm, paddingHorizontal: Spacing.xs, borderRadius: Radius.md, minHeight: 44 },
  rowMain: { flex: 1, minWidth: 0 },
  rowKind: { fontSize: FontSizes.xs, color: Colors.slate },
  rowTitle: { fontSize: FontSizes.base, fontWeight: '600', color: Colors.ink, marginTop: 1 },
  rowRight: { alignItems: 'flex-end', gap: 4 },
  amt: { fontWeight: '700', color: Colors.navy },
  muted: { color: Colors.slate, marginTop: 2 },
  linkText: { color: Colors.accent, fontWeight: '700', marginTop: Spacing.xs },
  allClear: { backgroundColor: Colors.successBg, marginTop: Spacing.lg },
  allClearText: { color: Colors.success, fontWeight: '600' },
  balanceCard: { marginTop: Spacing.xs },
  balanceLabel: { fontSize: FontSizes.sm, color: Colors.slate },
  balanceAmt: { fontSize: FontSizes.xxl, fontWeight: '800', color: Colors.navy, marginVertical: 2 },
  cta: { marginTop: Spacing.lg },
  enRoute: { borderColor: Colors.success, borderWidth: 1 },
  visitTop: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: Spacing.sm, marginBottom: 2 },
  visitWhen: { fontWeight: '700', color: Colors.navy, flexShrink: 1 },
  btnRow: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.sm, marginTop: Spacing.sm, alignItems: 'center' },
  smallBtn: { minHeight: 44, paddingHorizontal: Spacing.md, justifyContent: 'center', borderRadius: Radius.md, borderWidth: 1, borderColor: Colors.line, backgroundColor: Colors.white },
  smallBtnText: { color: Colors.navy, fontWeight: '600' },
  fieldLabel: { fontSize: FontSizes.sm, fontWeight: '600', color: Colors.ink, marginTop: Spacing.sm },
  input: {
    marginTop: Spacing.xs, minHeight: 64, borderWidth: 1, borderColor: Colors.line, borderRadius: Radius.md,
    padding: Spacing.sm, backgroundColor: Colors.white, color: Colors.ink, fontSize: FontSizes.base,
  },
  hint: { fontSize: FontSizes.xs, color: Colors.slate, marginTop: Spacing.xs },
  choiceRow: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.xs, marginTop: Spacing.xs },
  choice: { paddingHorizontal: Spacing.sm, minHeight: 36, justifyContent: 'center', borderRadius: Radius.pill, borderWidth: 1, borderColor: Colors.line, backgroundColor: Colors.white },
  choiceOn: { backgroundColor: Colors.navy, borderColor: Colors.navy },
  choiceText: { fontSize: FontSizes.sm, color: Colors.navy },
  bubble: { maxWidth: '85%', borderRadius: Radius.lg, padding: Spacing.sm, marginVertical: 4 },
  mine: { alignSelf: 'flex-end', backgroundColor: Colors.navy },
  theirs: { alignSelf: 'flex-start', backgroundColor: Colors.paper },
  bubbleText: { color: Colors.ink, fontSize: FontSizes.base },
  bubbleMeta: { fontSize: FontSizes.xs, color: Colors.slate, marginTop: 2 },
  composer: { flexDirection: 'row', gap: Spacing.sm, alignItems: 'flex-end', marginTop: Spacing.sm },
  toast: { position: 'absolute', left: Spacing.lg, right: Spacing.lg, bottom: Spacing.lg, maxWidth: 528, alignSelf: 'center', backgroundColor: Colors.navy, borderRadius: Radius.md, padding: Spacing.md },
  toastText: { color: Colors.white, fontWeight: '600', textAlign: 'center' },
  oopsTitle: { fontSize: FontSizes.xl, fontWeight: '700', color: Colors.navy, marginBottom: Spacing.sm },
  oopsBody: { color: Colors.slate, textAlign: 'center' },
  footer: { color: Colors.gray, fontSize: FontSizes.sm, textAlign: 'center', marginTop: Spacing.xl },
  pastVisitBorder: { borderBottomWidth: 1, borderBottomColor: Colors.line, marginBottom: Spacing.xs, paddingBottom: Spacing.xs },
  photoStrip: { marginTop: -4, marginBottom: Spacing.xs, paddingHorizontal: Spacing.xs },
  photoThumb: { width: 72, height: 72, borderRadius: Radius.md, backgroundColor: Colors.line },
});

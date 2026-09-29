// The CUSTOMER's page — /s/[code], opened from a text. No sign-in, no session:
// a homeowner taps the link and sees their quote, invoice, or added-work ask,
// and (for a decidable one) answers with one tap. Data comes from the share
// Edge Function's JSON mode; the code in the URL IS the authorization (signed,
// expiring). This screen exists because Supabase's shared domain refuses to
// render the function's own HTML (text/plain + sandbox CSP — Opus, Sep 22).
import { useLocalSearchParams, useRouter } from 'expo-router';
import React, { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Image, Platform, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';

import { customerStatus } from '@/lib/customer-status';
import { fmtDay } from '@/lib/dates';
import { SUPABASE_URL } from '@/lib/config';
import { fmtCents } from '@/lib/money';
import { printNow, usePrintArea } from '@/lib/print';
import { Colors, FontSizes, Radius, Spacing } from '@/lib/theme';
import { Badge, Button, Card } from '@/lib/ui';

interface ShareView {
  kind: 'estimate' | 'invoice' | 'job_change';
  businessName: string;
  customerName: string;
  title: string;
  status: string;
  totalCents: number;
  lineItems: { description: string; qty: number; unit_cents: number }[];
  dueOn: string | null;
  decidable: boolean;
  depositCents?: number;
  taxCents?: number;
  taxRateBps?: number;
  /** Invoices only (O16): settled so far, what's still owed, and whether a
   * customer may pay less than the balance (shop setting; never a deposit). */
  /** server-derived pre-tax subtotal (O14: no client money math) */
  subtotalCents?: number;
  paidCents?: number;
  balanceCents?: number;
  partialAllowed?: boolean;
}

interface VisitView {
  businessName: string;
  customerName: string;
  title: string;
  status: string;
  date: string | null;
  techs: string[];
  checklist: { text: string; done: true }[];
  photos: { url: string; caption: string | null }[];
  invoice: { status: string; totalCents: number; code: string } | null;
}

const KIND_LABEL = { estimate: 'Quote', invoice: 'Invoice', job_change: 'Added work' } as const;

// ---- Stripe.js (web only): loaded on demand the moment a REAL card payment
// starts (rails=sandbox/live return a clientSecret; the mock rail never gets
// here). Kept untyped on purpose — the SDK is injected at runtime.
/* eslint-disable @typescript-eslint/no-explicit-any */
interface StripeUi { stripe: any; elements: any }
async function loadStripeUi(publishableKey: string, clientSecret: string, mountId: string): Promise<StripeUi> {
  const w = window as any;
  if (!w.Stripe) {
    await new Promise<void>((resolve, reject) => {
      const s = document.createElement('script');
      s.src = 'https://js.stripe.com/v3';
      s.onload = () => resolve();
      s.onerror = () => reject(new Error('Could not load the card form — check your connection and try again.'));
      document.head.appendChild(s);
    });
  }
  const stripe = w.Stripe(publishableKey);
  const elements = stripe.elements({ clientSecret });
  elements.create('payment').mount(`#${mountId}`);
  return { stripe, elements };
}
/* eslint-enable @typescript-eslint/no-explicit-any */

export default function CustomerSharePage() {
  const { code } = useLocalSearchParams<{ code: string }>();
  const router = useRouter();
  const [view, setView] = useState<ShareView | null>(null);
  const [visit, setVisit] = useState<VisitView | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState(false);
  const [note, setNote] = useState('');
  const [depositCode, setDepositCode] = useState<string | null>(null);
  const [cardPay, setCardPay] = useState(false);
  const [cardUi, setCardUi] = useState<StripeUi | null>(null);
  const [cardOpen, setCardOpen] = useState(false);
  const [cardErr, setCardErr] = useState<string | null>(null);
  const [payAmount, setPayAmount] = useState('');
  const [payingPart, setPayingPart] = useState(false);
  const [payingCents, setPayingCents] = useState<number | null>(null);
  // docs/19 S11: a clean print of just this card, chrome-free — a homeowner
  // printing a paid invoice or visit summary shouldn't get the whole page.
  usePrintArea('share-card');

  const url = `${SUPABASE_URL}/functions/v1/share/${code ?? ''}`;

  const load = useCallback(async () => {
    try {
      const res = await fetch(url, { headers: { accept: 'application/json' } });
      const body = await res.json().catch(() => null);
      if (!res.ok || (!body?.view && !body?.visit)) throw new Error('This link is not valid or has expired. Ask the business to send a fresh one.');
      if (body.visit) { setVisit(body.visit as VisitView); setView(null); }
      else { setView(body.view as ShareView); setVisit(null); setCardPay(body.cardPay === true); }
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load this link.');
    }
  }, [url]);

  useEffect(() => { void load(); }, [load]);

  async function decide(decision: 'approve' | 'decline' | 'changes' | 'pay', amountCents?: number) {
    if (busy) return;
    setBusy(true);
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { accept: 'application/json', 'content-type': 'application/json' },
        body: JSON.stringify({ decision, note: note.trim(), ...(amountCents ? { amountCents } : {}) }),
      });
      const body = await res.json().catch(() => null);
      if (!res.ok || !body?.view) throw new Error('That did not go through — try again.');
      // Real rails (sandbox/live) return a clientSecret instead of settling:
      // mount Stripe's card form and let the customer confirm right here.
      if (decision === 'pay' && body.pay?.mode === 'stripe' && body.pay.clientSecret && Platform.OS === 'web') {
        setCardOpen(true);
        setCardErr(null);
        setTimeout(() => {
          void loadStripeUi(body.pay.publishableKey ?? '', body.pay.clientSecret, 'stripe-pay-el')
            .then(setCardUi)
            .catch((e2) => setCardErr(e2 instanceof Error ? e2.message : 'Could not load the card form.'));
        }, 50); // the mount node renders on the next frame
        setBusy(false);
        return;
      }
      setView(body.view as ShareView);
      setMessage(typeof body.message === 'string' ? body.message : null);
      setDepositCode(typeof body.depositShareCode === 'string' ? body.depositShareCode : null);
      setAsking(false);
      setPayingPart(false);
      setPayAmount('');
      if (!(decision === 'pay' && body.pay?.mode === 'stripe')) setPayingCents(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'That did not go through — try again.');
    } finally {
      setBusy(false);
    }
  }

  async function confirmCard() {
    if (!cardUi || busy) return;
    setBusy(true);
    setCardErr(null);
    try {
      const { error: e2 } = await cardUi.stripe.confirmPayment({
        elements: cardUi.elements,
        confirmParams: { return_url: window.location.href },
        redirect: 'if_required',
      });
      if (e2) { setCardErr(e2.message ?? 'The card was not accepted.'); return; }
      // Confirmed. The webhook settles the books; give it a beat, then reload.
      setCardOpen(false);
      setCardUi(null);
      setPayingCents(null);
      setMessage('Paid — thank you! A receipt is on its way.');
      setTimeout(() => { void load(); }, 2500);
    } finally {
      setBusy(false);
    }
  }

  if (error) {
    return (
      <View style={[styles.screen, styles.center]}>
        <Text style={styles.oopsTitle}>Hmm.</Text>
        <Text style={styles.oopsBody}>{error}</Text>
      </View>
    );
  }
  if (visit) {
    return (
      <ScrollView style={styles.screen} contentContainerStyle={styles.body}>
        {Platform.OS === 'web' && <Button label="Print" variant="ghost" onPress={printNow} />}
        <View nativeID="share-card">
          <Text style={styles.brand}>{visit.businessName}</Text>
          <Card>
            <View style={styles.head}>
              <View style={{ flex: 1 }}>
                <Text style={styles.kind}>Visit summary{visit.date ? ` · ${fmtDay(visit.date)}` : ''}</Text>
                <Text style={styles.title}>{visit.title}</Text>
              </View>
              <Badge label={visit.status === 'completed' || visit.status === 'invoiced' || visit.status === 'paid' ? 'done' : visit.status} tone="success" />
            </View>
            {visit.techs.length > 0 && (
              <Text style={styles.due}>Your crew: {visit.techs.join(', ')}</Text>
            )}
            {visit.checklist.length > 0 && (
              <>
                <Text style={styles.noteLabel}>What was done</Text>
                {visit.checklist.map((c, i) => (
                  <Text key={i} style={styles.checkDone}>✓  {c.text}</Text>
                ))}
              </>
            )}
          </Card>
          {visit.photos.length > 0 && (
            <Card>
              <Text style={styles.noteLabel}>Photos from the visit</Text>
              <View style={styles.photoGrid}>
                {visit.photos.map((p, i) => (
                  <Image key={i} source={{ uri: p.url }} accessibilityLabel={p.caption ?? 'Job photo'} style={styles.photoThumb} />
                ))}
              </View>
            </Card>
          )}
          {visit.invoice && (
            <Card>
              <View style={styles.totalRow}>
                <Text style={styles.totalLabel}>{visit.invoice.status === 'paid' ? 'Invoice — paid, thank you!' : 'Invoice'}</Text>
                <Text style={styles.totalAmt}>{fmtCents(visit.invoice.totalCents)}</Text>
              </View>
              {visit.invoice.status !== 'paid' && (
                <Button label="View & pay the invoice" onPress={() => router.push(`/s/${visit.invoice!.code}` as never)} />
              )}
            </Card>
          )}
          <Text style={styles.footer}>Sent with Payrocket</Text>
        </View>
      </ScrollView>
    );
  }
  if (!view) {
    return (
      <View style={[styles.screen, styles.center]}>
        <ActivityIndicator color={Colors.accent} />
      </View>
    );
  }

  const tone = view.status === 'approved' || view.status === 'paid' ? 'success'
    : view.status === 'declined' ? 'danger' : 'info';

  return (
    <ScrollView style={styles.screen} contentContainerStyle={styles.body}>
      {Platform.OS === 'web' && <Button label="Print" variant="ghost" onPress={printNow} />}
      <View nativeID="share-card">
      <Text style={styles.brand}>{view.businessName}</Text>
      <Card>
        <View style={styles.head}>
          <View style={{ flex: 1 }}>
            <Text style={styles.kind}>{KIND_LABEL[view.kind]} for {view.customerName.split(' ')[0]}</Text>
            <Text style={styles.title}>{view.title}</Text>
          </View>
          <Badge label={customerStatus(view.kind, view.status)} tone={tone} />
        </View>

        {view.lineItems.map((li, i) => (
          <View key={i} style={styles.itemRow}>
            <Text style={styles.itemDesc}>{li.description}{li.qty > 1 ? `  ×${li.qty}` : ''}</Text>
            <Text style={styles.itemAmt}>{fmtCents(li.unit_cents)}{li.qty > 1 ? ' ea' : ''}</Text>
          </View>
        ))}
        {view.taxCents ? (
          <View style={styles.itemRow}>
            <Text style={styles.itemDesc}>Subtotal</Text>
            <Text style={styles.itemAmt}>{fmtCents(view.subtotalCents ?? view.totalCents)}</Text>
          </View>
        ) : null}
        {view.taxCents ? (
          <View style={styles.itemRow}>
            <Text style={styles.itemDesc}>Sales tax ({((view.taxRateBps ?? 0) / 100).toFixed(2)}%)</Text>
            <Text style={styles.itemAmt}>{fmtCents(view.taxCents)}</Text>
          </View>
        ) : null}
        <View style={styles.totalRow}>
          <Text style={styles.totalLabel}>Total</Text>
          <Text style={styles.totalAmt}>{fmtCents(view.totalCents)}</Text>
        </View>
        {(view.paidCents ?? 0) > 0 && (view.status === 'sent' || view.status === 'overdue') && (
          <>
            <View style={styles.itemRow}>
              <Text style={styles.itemDesc}>Paid so far</Text>
              <Text style={styles.itemAmt}>{fmtCents(view.paidCents ?? 0)}</Text>
            </View>
            <View style={styles.totalRow}>
              <Text style={styles.totalLabel}>Still owed</Text>
              <Text style={styles.totalAmt}>{fmtCents(view.balanceCents ?? 0)}</Text>
            </View>
          </>
        )}
        {view.dueOn && view.status !== 'paid' && view.status !== 'void' && view.status !== 'refunded' ? <Text style={styles.due}>Due {fmtDay(view.dueOn)}</Text> : null}
      </Card>

      {message ? <Text style={styles.message}>{message}</Text> : null}

      {depositCode && (
        <Card>
          <Button label={`Pay your ${view.depositCents ? fmtCents(view.depositCents) + ' ' : ''}deposit now`} onPress={() => router.push(`/s/${depositCode}` as never)} />
          <Text style={styles.payNote}>Locks in your spot on the schedule — also texted to you for later.</Text>
        </Card>
      )}

      {view.kind === 'invoice' && (view.status === 'sent' || view.status === 'overdue') && !message && (
        <Card>
          {!cardPay ? (
            // Honest mock-mode state (docs/17 P0-1): no fake Pay button.
            <Text style={styles.payNote}>
              Online card payment is coming soon — for now, pay by check or cash with your technician and {view.businessName} records it on the spot.
            </Text>
          ) : !cardOpen ? (
            <>
              {(() => {
                const dueCents = view.balanceCents ?? view.totalCents;
                if (view.partialAllowed && !payingPart) {
                  return (
                    <>
                      <Button label={busy ? 'One moment…' : `Pay ${fmtCents(dueCents)} by card`} onPress={() => { setPayingCents(dueCents); void decide('pay', dueCents); }} disabled={busy} />
                      <Button label="Pay a different amount" variant="secondary" onPress={() => { setPayingPart(true); setPayAmount((dueCents / 100).toFixed(2)); }} disabled={busy} />
                    </>
                  );
                }
                if (view.partialAllowed && payingPart) {
                  return (
                    <>
                      <Text style={styles.noteLabel}>How much would you like to pay?</Text>
                      <TextInput
                        value={payAmount}
                        onChangeText={setPayAmount}
                        placeholder={(dueCents / 100).toFixed(2)}
                        placeholderTextColor={Colors.gray}
                        keyboardType="decimal-pad"
                        style={styles.noteInput}
                      />
                      <Button
                        label={busy ? 'One moment…' : 'Continue to card'}
                        onPress={() => {
                          const cents = Math.round(Number(payAmount.replace(/[^0-9.]/g, '')) * 100);
                          if (Number.isFinite(cents) && cents > 0) { setPayingCents(cents); void decide('pay', cents); }
                        }}
                        disabled={busy || !payAmount.trim()}
                      />
                      <Button label="Pay the full amount instead" variant="ghost" onPress={() => { setPayingPart(false); setPayAmount(''); }} disabled={busy} />
                    </>
                  );
                }
                return <Button label={busy ? 'One moment…' : `Pay ${fmtCents(dueCents)} by card`} onPress={() => { setPayingCents(dueCents); void decide('pay', dueCents); }} disabled={busy} />;
              })()}
              <Text style={styles.payNote}>
                Or pay by check or cash with your technician — {view.businessName} records it either way.
              </Text>
            </>
          ) : (
            <>
              {/* Stripe's Payment Element mounts into this real DOM node (web only). */}
              {Platform.OS === 'web' ? React.createElement('div', { id: 'stripe-pay-el' }) : null}
              {!cardUi && !cardErr ? <ActivityIndicator color={Colors.accent} style={{ marginVertical: Spacing.md }} /> : null}
              {cardErr ? <Text style={[styles.payNote, { color: Colors.danger }]}>{cardErr}</Text> : null}
              <Button label={busy ? 'Paying…' : `Pay ${fmtCents(payingCents ?? view.totalCents)}`} onPress={() => void confirmCard()} disabled={busy || !cardUi} />
              <Button label="Never mind" variant="ghost" onPress={() => { setCardOpen(false); setCardUi(null); setPayingCents(null); }} disabled={busy} />
            </>
          )}
        </Card>
      )}

      {view.decidable && !message && (
        <Card>
          {!asking ? (
            <>
              <Button label={busy ? 'Sending…' : `Approve — ${fmtCents(view.totalCents)}`} onPress={() => void decide('approve')} disabled={busy} />
              {view.kind === 'estimate' && view.depositCents ? (
                <Text style={styles.payNote}>Approving sends you a {fmtCents(view.depositCents)} deposit invoice — paying it locks in your spot.</Text>
              ) : null}
              {view.kind !== 'job_change' && (
                <Button label="Ask for changes" variant="secondary" onPress={() => setAsking(true)} disabled={busy} />
              )}
              <Button label="Decline" variant="ghost" onPress={() => void decide('decline')} disabled={busy} />
            </>
          ) : (
            <>
              <Text style={styles.noteLabel}>What should they change?</Text>
              <TextInput
                value={note}
                onChangeText={setNote}
                placeholder="e.g. can we do the cheaper unit?"
                placeholderTextColor={Colors.gray}
                style={styles.noteInput}
                multiline
                accessibilityLabel="Requested changes"
              />
              <Button label={busy ? 'Sending…' : 'Send it back'} onPress={() => void decide('changes')} disabled={busy || !note.trim()} />
              <Button label="Never mind" variant="ghost" onPress={() => setAsking(false)} />
            </>
          )}
        </Card>
      )}

      <Text style={styles.footer}>Sent with Payrocket</Text>
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: Colors.paper },
  body: { padding: Spacing.lg, paddingTop: Spacing.xl, maxWidth: 560, width: '100%', alignSelf: 'center' },
  center: { alignItems: 'center', justifyContent: 'center', padding: Spacing.xl },
  brand: { fontSize: FontSizes.lg, fontWeight: '700', color: Colors.navy, marginBottom: Spacing.md },
  head: { flexDirection: 'row', alignItems: 'flex-start', gap: Spacing.sm, marginBottom: Spacing.md },
  kind: { fontSize: FontSizes.sm, color: Colors.slate },
  title: { fontSize: FontSizes.lg, fontWeight: '600', color: Colors.ink, marginTop: 2 },
  itemRow: { flexDirection: 'row', justifyContent: 'space-between', gap: Spacing.md, paddingVertical: Spacing.xs },
  itemDesc: { flex: 1, color: Colors.ink },
  itemAmt: { color: Colors.slate },
  totalRow: { flexDirection: 'row', justifyContent: 'space-between', borderTopWidth: 1, borderTopColor: Colors.line, marginTop: Spacing.sm, paddingTop: Spacing.sm },
  totalLabel: { fontWeight: '600', color: Colors.ink },
  totalAmt: { fontWeight: '700', color: Colors.navy, fontSize: FontSizes.base },
  due: { color: Colors.slate, marginTop: Spacing.xs, fontSize: FontSizes.sm },
  message: { color: Colors.success, fontWeight: '600', marginVertical: Spacing.md, textAlign: 'center' },
  noteLabel: { color: Colors.ink, fontWeight: '600', marginBottom: Spacing.xs },
  noteInput: { borderWidth: 1, borderColor: Colors.line, borderRadius: Radius.md, backgroundColor: Colors.white, color: Colors.ink, padding: Spacing.sm, minHeight: 72, marginBottom: Spacing.sm },
  checkDone: { color: Colors.ink, paddingVertical: 2 },
  checkOpen: { color: Colors.gray, paddingVertical: 2 },
  photoGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.sm },
  photoThumb: { width: 100, height: 100, borderRadius: Radius.md, backgroundColor: Colors.paper },
  oopsTitle: { fontSize: FontSizes.xl, fontWeight: '700', color: Colors.navy, marginBottom: Spacing.sm },
  oopsBody: { color: Colors.slate, textAlign: 'center' },
  payNote: { color: Colors.slate, textAlign: 'center', marginTop: Spacing.sm, fontSize: FontSizes.sm },
  footer: { color: Colors.gray, fontSize: FontSizes.sm, textAlign: 'center', marginTop: Spacing.xl },
});

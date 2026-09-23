// The customer PORTAL — /p/[code], the persistent "my stuff with this
// business" page texted when the customer is created. No sign-in: the signed,
// long-lived code in the URL is the authorization. Lists every quote,
// invoice, and pending added-work ask, newest first; each row opens its own
// /s page (approve, ask for changes, pay) with a fresh per-document code.
import { useLocalSearchParams, useRouter } from 'expo-router';
import React, { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';

import { customerStatus } from '@/lib/customer-status';
import { fmtDay } from '@/lib/dates';
import { SUPABASE_URL } from '@/lib/config';
import { fmtCents } from '@/lib/money';
import { Colors, FontSizes, Radius, Spacing } from '@/lib/theme';
import { Badge, Card } from '@/lib/ui';

interface PortalDoc {
  kind: 'estimate' | 'invoice' | 'job_change';
  id: string;
  title: string;
  status: string;
  totalCents: number;
  date: string | null;
  code: string;
}
interface PortalView { businessName: string; customerName: string; docs: PortalDoc[] }

const KIND_LABEL = { estimate: 'Quote', invoice: 'Invoice', job_change: 'Added work' } as const;
const toneFor = (status: string): 'info' | 'success' | 'warning' | 'danger' =>
  status === 'paid' || status === 'approved' ? 'success'
  : status === 'sent' || status === 'needs your OK' ? 'warning'
  : status === 'overdue' || status === 'declined' ? 'danger' : 'info';

export default function CustomerPortalPage() {
  const { code } = useLocalSearchParams<{ code: string }>();
  const router = useRouter();
  const [view, setView] = useState<PortalView | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch(`${SUPABASE_URL}/functions/v1/share/${code ?? ''}`, { headers: { accept: 'application/json' } });
      const body = await res.json().catch(() => null);
      if (!res.ok || !body?.portal) throw new Error('This link is not valid or has expired. Ask the business to send a fresh one.');
      setView(body.portal as PortalView);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load this page.');
    }
  }, [code]);
  useEffect(() => { void load(); }, [load]);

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

  const needsYou = view.docs.filter((d) => d.kind === 'job_change' || d.status === 'sent' || d.status === 'overdue');
  const rest = view.docs.filter((d) => !needsYou.includes(d));

  const Row = ({ d }: { d: PortalDoc }) => (
    <Pressable
      accessibilityRole="link"
      accessibilityLabel={`${KIND_LABEL[d.kind]}: ${d.title}`}
      onPress={() => router.push(`/s/${d.code}` as never)}
      style={({ pressed }) => [styles.docRow, pressed && { backgroundColor: Colors.paper }]}
    >
      <View style={{ flex: 1 }}>
        <Text style={styles.docKind}>{KIND_LABEL[d.kind]}{d.date ? ` · ${fmtDay(d.date)}` : ''}</Text>
        <Text style={styles.docTitle} numberOfLines={1}>{d.title}</Text>
      </View>
      <View style={styles.docRight}>
        <Text style={styles.docAmt}>{fmtCents(d.totalCents)}</Text>
        <Badge label={customerStatus(d.kind, d.status)} tone={toneFor(d.status)} />
      </View>
    </Pressable>
  );

  return (
    <ScrollView style={styles.screen} contentContainerStyle={styles.body}>
      <Text style={styles.brand}>{view.businessName}</Text>
      <Text style={styles.hello}>Hi {view.customerName.split(' ')[0]} — everything with {view.businessName}, in one place.</Text>

      {view.docs.length === 0 && (
        <Card><Text style={styles.empty}>Nothing here yet — your quotes and invoices will show up as they're sent.</Text></Card>
      )}

      {needsYou.length > 0 && (
        <>
          <Text style={styles.sectionLabel}>Waiting on you</Text>
          <Card>{needsYou.map((d) => <Row key={`${d.kind}-${d.id}`} d={d} />)}</Card>
        </>
      )}
      {rest.length > 0 && (
        <>
          <Text style={styles.sectionLabel}>History</Text>
          <Card>{rest.map((d) => <Row key={`${d.kind}-${d.id}`} d={d} />)}</Card>
        </>
      )}

      <Text style={styles.footer}>Sent with Payrocket</Text>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: Colors.paper },
  body: { padding: Spacing.lg, paddingTop: Spacing.xl, maxWidth: 560, width: '100%', alignSelf: 'center' },
  center: { alignItems: 'center', justifyContent: 'center', padding: Spacing.xl },
  brand: { fontSize: FontSizes.xl, fontWeight: '800', color: Colors.navy },
  hello: { color: Colors.slate, marginTop: Spacing.xs, marginBottom: Spacing.lg },
  sectionLabel: {
    fontSize: FontSizes.xs, fontWeight: '700', color: Colors.gray,
    textTransform: 'uppercase', letterSpacing: 0.8, marginBottom: Spacing.xs, marginTop: Spacing.md,
  },
  docRow: {
    flexDirection: 'row', alignItems: 'center', gap: Spacing.md,
    paddingVertical: Spacing.sm, borderRadius: Radius.md, paddingHorizontal: Spacing.xs,
  },
  docKind: { fontSize: FontSizes.xs, color: Colors.slate },
  docTitle: { fontSize: FontSizes.base, fontWeight: '600', color: Colors.ink, marginTop: 1 },
  docRight: { alignItems: 'flex-end', gap: 4 },
  docAmt: { fontWeight: '700', color: Colors.navy },
  empty: { color: Colors.slate },
  oopsTitle: { fontSize: FontSizes.xl, fontWeight: '700', color: Colors.navy, marginBottom: Spacing.sm },
  oopsBody: { color: Colors.slate, textAlign: 'center' },
  footer: { color: Colors.gray, fontSize: FontSizes.sm, textAlign: 'center', marginTop: Spacing.xl },
});

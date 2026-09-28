/** A clean, print-friendly receipt for a paid invoice (docs/19 S11). View
 * only — no sends here; Resend wiring for emailing it comes with that vendor
 * flip (docs/16). On web, "Print" opens the OS print dialog scoped to just
 * this card (usePrintArea); on native, this same read-only layout is the
 * "share it" surface (screenshot, or the OS share sheet on the screenshot). */
import { useLocalSearchParams, useRouter } from 'expo-router';
import { Platform, ScrollView, StyleSheet, Text, View } from 'react-native';

import { fmtDay } from '@/lib/dates';
import { useSelect } from '@/lib/data';
import { fmtCents } from '@/lib/money';
import { printNow, usePrintArea } from '@/lib/print';
import { useSession } from '@/lib/session-context';
import { Colors, FontSizes, Radius, Spacing } from '@/lib/theme';
import { Button, Empty, ErrorNote, Loading } from '@/lib/ui';

interface ReceiptRow {
  id: string;
  customer_id: string;
  title: string;
  status: 'draft' | 'sent' | 'paid' | 'overdue' | 'void' | 'refunded';
  amount_cents: string | number;
  paid_via: string | null;
  paid_at: string | null;
  tax_cents: string | number;
  tax_rate_bps: number;
  line_items: { description: string; qty: number; unit_cents: number; taxable?: boolean }[];
}

const PAID_VIA_LABEL: Record<string, string> = {
  check: 'Check', cash: 'Cash', card: 'Card', ach: 'Bank transfer', stripe: 'Card (online)',
};

export default function ReceiptScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const session = useSession();
  const invoices = useSelect<ReceiptRow>('invoice', `id=eq.${id}`);
  const inv = invoices.rows[0];
  const customers = useSelect<{ id: string; name: string; address: string }>(
    'customer', `id=eq.${inv?.customer_id ?? 'none'}&select=id,name,address`,
  );
  const customer = customers.rows[0];
  usePrintArea('receipt-card');

  if (invoices.loading && !inv) return <Loading label="Loading the receipt…" />;
  if (invoices.error) return <ErrorNote message={invoices.error} onRetry={invoices.refresh} />;
  if (!inv) return <Empty message="Invoice not found." />;
  if (inv.status !== 'paid') {
    return <Empty message="This invoice hasn't been paid yet — there's no receipt until it is." />;
  }

  const subtotal = Number(inv.amount_cents) - Number(inv.tax_cents);

  return (
    <ScrollView contentContainerStyle={styles.screen}>
      <View style={styles.toolbar}>
        <Button label="‹ Back" variant="ghost" onPress={() => router.back()} />
        {Platform.OS === 'web' && <Button label="Print" variant="secondary" onPress={printNow} />}
      </View>

      <View nativeID="receipt-card" style={styles.card}>
        <Text style={styles.brand}>{session.actor?.tenantName ?? 'Receipt'}</Text>
        <Text style={styles.stamp}>PAID IN FULL</Text>

        <View style={styles.metaRow}>
          <View style={{ flex: 1 }}>
            <Text style={styles.label}>Billed to</Text>
            <Text style={styles.value}>{customer?.name ?? '—'}</Text>
            {customer?.address ? <Text style={styles.meta}>{customer.address}</Text> : null}
          </View>
          <View style={{ flex: 1 }}>
            <Text style={styles.label}>Paid</Text>
            <Text style={styles.value}>{fmtDay(inv.paid_at)}</Text>
            {inv.paid_via ? <Text style={styles.meta}>{PAID_VIA_LABEL[inv.paid_via] ?? inv.paid_via}</Text> : null}
          </View>
        </View>

        <Text style={styles.title}>{inv.title}</Text>

        {inv.line_items.map((li, i) => (
          <View key={i} style={styles.itemRow}>
            <Text style={styles.itemDesc}>{li.description}{li.qty > 1 ? `  ×${li.qty}` : ''}</Text>
            <Text style={styles.itemAmt}>{fmtCents(li.unit_cents * li.qty)}</Text>
          </View>
        ))}
        {Number(inv.tax_cents) > 0 && (
          <>
            <View style={styles.itemRow}>
              <Text style={styles.itemDesc}>Subtotal</Text>
              <Text style={styles.itemAmt}>{fmtCents(subtotal)}</Text>
            </View>
            <View style={styles.itemRow}>
              <Text style={styles.itemDesc}>Sales tax ({(inv.tax_rate_bps / 100).toFixed(2)}%)</Text>
              <Text style={styles.itemAmt}>{fmtCents(inv.tax_cents)}</Text>
            </View>
          </>
        )}
        <View style={styles.totalRow}>
          <Text style={styles.totalLabel}>Total paid</Text>
          <Text style={styles.totalAmt}>{fmtCents(inv.amount_cents)}</Text>
        </View>

        <Text style={styles.footer}>Thank you for your business.</Text>
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  screen: { padding: Spacing.lg, paddingBottom: Spacing.xxxl, alignItems: 'center' },
  toolbar: { flexDirection: 'row', justifyContent: 'space-between', width: '100%', maxWidth: 480, marginBottom: Spacing.md },
  card: {
    width: '100%', maxWidth: 480, backgroundColor: Colors.white, borderRadius: Radius.lg,
    borderWidth: 1, borderColor: Colors.line, padding: Spacing.xl,
  },
  brand: { fontSize: FontSizes.lg, fontWeight: '900', color: Colors.ink, textAlign: 'center' },
  stamp: {
    fontSize: FontSizes.xs, fontWeight: '900', color: Colors.success, textAlign: 'center',
    letterSpacing: 1.5, marginTop: Spacing.xs, marginBottom: Spacing.lg,
  },
  metaRow: { flexDirection: 'row', gap: Spacing.md, marginBottom: Spacing.lg },
  label: { fontSize: FontSizes.xs, color: Colors.slate, textTransform: 'uppercase', letterSpacing: 0.5 },
  value: { fontSize: FontSizes.sm, fontWeight: '700', color: Colors.ink, marginTop: 2 },
  meta: { fontSize: FontSizes.xs, color: Colors.slate, marginTop: 1 },
  title: {
    fontSize: FontSizes.base, fontWeight: '800', color: Colors.ink, borderTopWidth: 1,
    borderTopColor: Colors.line, paddingTop: Spacing.md, marginBottom: Spacing.sm,
  },
  itemRow: { flexDirection: 'row', justifyContent: 'space-between', paddingVertical: Spacing.xs },
  itemDesc: { flex: 1, fontSize: FontSizes.sm, color: Colors.ink },
  itemAmt: { fontSize: FontSizes.sm, color: Colors.slate },
  totalRow: {
    flexDirection: 'row', justifyContent: 'space-between', borderTopWidth: 1, borderTopColor: Colors.line,
    paddingTop: Spacing.sm, marginTop: Spacing.xs,
  },
  totalLabel: { fontSize: FontSizes.base, fontWeight: '900', color: Colors.ink },
  totalAmt: { fontSize: FontSizes.base, fontWeight: '900', color: Colors.accent },
  footer: { fontSize: FontSizes.xs, color: Colors.slate, textAlign: 'center', marginTop: Spacing.xl },
});

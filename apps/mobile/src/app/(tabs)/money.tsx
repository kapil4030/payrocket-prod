/** Money — every invoice on the books, grouped by where it stands. The spine
 * ends at "sent" (payments return later), so this is the collect-later list. */
import { useRouter } from 'expo-router';
import React from 'react';
import { Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native';

import { useCommand, useSelect } from '@/lib/data';
import { fmtCents } from '@/lib/money';
import { Colors, FontSizes, Spacing } from '@/lib/theme';
import { Badge, Card, Empty, ErrorNote, Loading, SectionLabel } from '@/lib/ui';

interface InvListRow {
  id: string;
  customer_id: string;
  title: string;
  status: 'draft' | 'sent' | 'paid' | 'overdue' | 'void';
  amount_cents: string | number;
  due_on: string | null;
}

const GROUPS: { key: InvListRow['status'][]; label: string; tone: 'danger' | 'warning' | 'info' | 'success' }[] = [
  { key: ['overdue'], label: 'Overdue', tone: 'danger' },
  { key: ['sent'], label: 'Awaiting payment', tone: 'warning' },
  { key: ['draft'], label: 'Drafts', tone: 'info' },
  { key: ['paid'], label: 'Paid', tone: 'success' },
];

interface BalanceRow { account: string; balance_cents: string | number }

export default function MoneyScreen() {
  const invoices = useSelect<InvListRow>('invoice', 'select=id,customer_id,title,status,amount_cents,due_on&order=due_on.asc.nullslast');
  // The BOOKS, not a client-side sum (rule 3): balances is the ledger view.
  const balances = useSelect<BalanceRow>('balances', 'select=account,balance_cents');
  const cmd = useCommand();
  const router = useRouter();
  const receivables = balances.rows.find((b) => b.account === 'business:receivables');
  const revenue = balances.rows.find((b) => b.account === 'business:revenue');

  return (
    <ScrollView
      contentContainerStyle={styles.screen}
      refreshControl={<RefreshControl refreshing={invoices.loading} onRefresh={invoices.refresh} tintColor={Colors.navy} />}
    >
      {cmd.error ? <ErrorNote message={cmd.error} onRetry={cmd.clearError} /> : null}
      {invoices.error ? <ErrorNote message={invoices.error} onRetry={invoices.refresh} /> : null}

      {(receivables || revenue) && (
        <Card>
          <View style={styles.balanceRow}>
            <View style={{ flex: 1 }}>
              <Text style={styles.balanceLabel}>Owed to you</Text>
              <Text style={styles.balanceAmt}>{fmtCents(receivables?.balance_cents ?? 0)}</Text>
            </View>
            <View style={{ flex: 1 }}>
              <Text style={styles.balanceLabel}>Billed all-time</Text>
              <Text style={styles.balanceAmt}>{fmtCents(-Number(revenue?.balance_cents ?? 0))}</Text>
            </View>
          </View>
          <Text style={styles.balanceNote}>Straight from the ledger — every figure double-entry, nothing computed on this phone.</Text>
        </Card>
      )}

      {invoices.loading && invoices.rows.length === 0 ? (
        <Loading label="Loading invoices…" />
      ) : invoices.rows.length === 0 ? (
        <Empty message="No invoices yet — close a job and draft one from it." />
      ) : (
        GROUPS.map(({ key, label, tone }) => {
          const rows = invoices.rows.filter((i) => key.includes(i.status));
          if (rows.length === 0) return null;
          return (
            <View key={label}>
              <SectionLabel>{`${label} · ${rows.length}`}</SectionLabel>
              <Card style={{ paddingVertical: Spacing.xs }}>
                {rows.map((inv, i) => (
                  <Pressable
                    key={inv.id}
                    style={[styles.row, i < rows.length - 1 && styles.rowBorder]}
                    onPress={() => router.push(`/invoice/${inv.id}`)}
                    accessibilityRole="button"
                    accessibilityLabel={`Open invoice ${inv.title}`}
                  >
                    <View style={{ flex: 1 }}>
                      <Text style={styles.title}>{inv.title}</Text>
                      <Text style={styles.meta}>{inv.due_on ? `Due ${inv.due_on}` : 'No due date yet'}</Text>
                    </View>
                    <Text style={styles.amount}>{fmtCents(inv.amount_cents)}</Text>
                    <Badge label={inv.status} tone={tone} />
                  </Pressable>
                ))}
              </Card>
            </View>
          );
        })
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  screen: { padding: Spacing.lg, paddingBottom: Spacing.xxxl },
  row: { flexDirection: 'row', alignItems: 'center', gap: Spacing.sm, paddingVertical: Spacing.sm, paddingHorizontal: Spacing.xs },
  rowBorder: { borderBottomWidth: 1, borderBottomColor: Colors.line },
  title: { fontSize: FontSizes.sm, fontWeight: '800', color: Colors.ink },
  meta: { fontSize: FontSizes.xs, color: Colors.slate, marginTop: 1 },
  amount: { fontSize: FontSizes.sm, fontWeight: '900', color: Colors.ink },
  balanceRow: { flexDirection: 'row', gap: Spacing.md },
  balanceLabel: { fontSize: FontSizes.xs, fontWeight: '800', color: Colors.slate, textTransform: 'uppercase', letterSpacing: 0.5 },
  balanceAmt: { fontSize: FontSizes.xl, fontWeight: '900', color: Colors.accent, marginTop: 2 },
  balanceNote: { fontSize: FontSizes.xs, color: Colors.gray, marginTop: Spacing.sm },
});

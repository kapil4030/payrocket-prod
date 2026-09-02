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

export default function MoneyScreen() {
  const invoices = useSelect<InvListRow>('invoice', 'select=id,customer_id,title,status,amount_cents,due_on&order=due_on.asc.nullslast');
  const cmd = useCommand();
  const router = useRouter();

  return (
    <ScrollView
      contentContainerStyle={styles.screen}
      refreshControl={<RefreshControl refreshing={invoices.loading} onRefresh={invoices.refresh} tintColor={Colors.navy} />}
    >
      {cmd.error ? <ErrorNote message={cmd.error} onRetry={cmd.clearError} /> : null}
      {invoices.error ? <ErrorNote message={invoices.error} onRetry={invoices.refresh} /> : null}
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
});

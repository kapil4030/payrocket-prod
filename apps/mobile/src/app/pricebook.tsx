/**
 * Price book — the priced work the assistant assembles quotes from. Every
 * active item here is quote-drafting raw material: a new lead whose own words
 * name an item gets a draft quote proposed automatically (docs/12 reduction
 * #5). Owner/dispatcher manage it; items deactivate, never delete.
 */
import React, { useState } from 'react';
import { ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';

import { useCommand, useSelect } from '@/lib/data';
import { notify } from '@/lib/notice';
import { useSession } from '@/lib/session-context';
import { Colors, FontSizes, Radius, Spacing } from '@/lib/theme';
import { Badge, Button, Card, Empty, ErrorNote, SectionLabel } from '@/lib/ui';

interface ItemRow { id: string; name: string; description: string; trade: string; unit: string; unit_price_cents: string | number; active: boolean }

const money = (cents: number) => `$${(cents / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

export default function PriceBookScreen() {
  const session = useSession();
  const cmd = useCommand();
  const items = useSelect<ItemRow>('price_book_item', 'select=id,name,description,trade,unit,unit_price_cents,active&order=active.desc,name');
  const canManage = session.actor?.role === 'owner' || session.actor?.role === 'dispatcher';

  const [adding, setAdding] = useState(false);
  const [draft, setDraft] = useState({ name: '', trade: '', price: '' });

  async function save() {
    const cents = Math.round(Number(draft.price.replace(/[^0-9.]/g, '')) * 100);
    if (!draft.name.trim() || !Number.isFinite(cents) || cents < 0) return;
    const ok = await cmd.run('pricebook.save', { name: draft.name.trim(), trade: draft.trade.trim().toLowerCase(), unitCents: cents });
    if (ok) {
      setDraft({ name: '', trade: '', price: '' });
      setAdding(false);
      notify(`${draft.name.trim()} added — new leads that mention it get a draft quote.`);
      items.refresh();
    }
  }

  async function toggle(it: ItemRow) {
    const ok = await cmd.run('pricebook.save', {
      id: it.id, name: it.name, description: it.description, trade: it.trade, unit: it.unit,
      unitCents: Number(it.unit_price_cents), active: !it.active,
    });
    if (ok) {
      notify(it.active ? `${it.name} deactivated — the assistant stops quoting it.` : `${it.name} is back in the book.`);
      items.refresh();
    }
  }

  return (
    <ScrollView contentContainerStyle={styles.screen}>
      {cmd.error ? <ErrorNote message={cmd.error} onRetry={cmd.clearError} /> : null}
      {items.error ? <ErrorNote message={items.error} onRetry={items.refresh} /> : null}

      <SectionLabel>{`Priced work · ${items.rows.filter((i) => i.active).length} active`}</SectionLabel>
      <Text style={styles.hint}>
        The assistant drafts quotes from this list: a new lead whose message names an item gets the quote proposed for your approval.
      </Text>

      {items.rows.length === 0 ? (
        <Empty message="No priced work yet. Add the jobs you quote most — water heater replacement, drain cleaning, AC tune-up — and new leads start arriving pre-quoted." />
      ) : (
        <Card style={{ paddingVertical: Spacing.xs }}>
          {items.rows.map((it, i) => (
            <View key={it.id} style={[styles.row, i < items.rows.length - 1 && styles.rowBorder, !it.active && styles.rowInactive]}>
              <View style={{ flex: 1 }}>
                <Text style={styles.name}>{it.name}</Text>
                <Text style={styles.meta}>
                  {money(Number(it.unit_price_cents))} · {it.unit}{it.trade ? ` · ${it.trade}` : ' · any trade'}
                </Text>
              </View>
              {!it.active && <Badge label="off" tone="warning" />}
              {canManage && (
                <Button label={it.active ? 'Deactivate' : 'Reactivate'} variant="ghost" onPress={() => void toggle(it)} disabled={cmd.busy} />
              )}
            </View>
          ))}
        </Card>
      )}

      {canManage && !adding && <Button label="Add priced work" onPress={() => setAdding(true)} />}
      {canManage && adding && (
        <Card>
          <Text style={styles.formLabel}>Name (the words customers use)</Text>
          <TextInput style={styles.input} value={draft.name} onChangeText={(t) => setDraft((d) => ({ ...d, name: t }))} placeholder="Water heater replacement (50 gal)" placeholderTextColor={Colors.gray} />
          <Text style={styles.formLabel}>Price</Text>
          <TextInput style={styles.input} value={draft.price} onChangeText={(t) => setDraft((d) => ({ ...d, price: t }))} placeholder="1850" placeholderTextColor={Colors.gray} keyboardType="decimal-pad" />
          <Text style={styles.formLabel}>Trade (blank = any)</Text>
          <TextInput style={styles.input} value={draft.trade} onChangeText={(t) => setDraft((d) => ({ ...d, trade: t }))} placeholder="plumbing" placeholderTextColor={Colors.gray} autoCapitalize="none" />
          <Button label={cmd.busy ? 'Saving…' : 'Save to the book'} onPress={() => void save()} disabled={cmd.busy || !draft.name.trim() || !draft.price.trim()} />
          <Button label="Cancel" variant="ghost" onPress={() => { setAdding(false); setDraft({ name: '', trade: '', price: '' }); }} />
        </Card>
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  screen: { padding: Spacing.lg, paddingBottom: Spacing.xxxl },
  hint: { fontSize: FontSizes.xs, color: Colors.slate, lineHeight: 17, marginBottom: Spacing.sm },
  row: { flexDirection: 'row', alignItems: 'center', gap: Spacing.sm, paddingVertical: Spacing.sm, paddingHorizontal: Spacing.xs },
  rowBorder: { borderBottomWidth: 1, borderBottomColor: Colors.line },
  rowInactive: { opacity: 0.55 },
  name: { fontSize: FontSizes.sm, fontWeight: '700', color: Colors.ink },
  meta: { fontSize: FontSizes.xs, color: Colors.slate, marginTop: 1 },
  formLabel: { fontSize: FontSizes.xs, fontWeight: '700', color: Colors.slate, marginTop: Spacing.sm, marginBottom: 4 },
  input: {
    borderWidth: 1, borderColor: Colors.line, borderRadius: Radius.md, backgroundColor: Colors.white,
    paddingHorizontal: Spacing.sm, paddingVertical: Spacing.sm, fontSize: FontSizes.sm, color: Colors.ink,
  },
});

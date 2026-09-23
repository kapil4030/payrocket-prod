/** Customers, live through RLS. Tap through for history + a new quote. */
import { useRouter } from 'expo-router';
import React, { useState } from 'react';
import { Pressable, RefreshControl, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';

import type { CustomerRow } from '@field-os/client';

import { useCommand, useSelect } from '@/lib/data';
import { notify } from '@/lib/notice';
import { useSession } from '@/lib/session-context';
import { Colors, FontSizes, Radius, Spacing } from '@/lib/theme';
import { Button, Card, Empty, ErrorNote, Loading, SectionLabel } from '@/lib/ui';

export default function CustomersScreen() {
  const customers = useSelect<CustomerRow>('customer', 'select=id,name,phone,email,address,property_notes&order=name');
  const cmd = useCommand();
  const router = useRouter();
  const session = useSession();
  const canEdit = session.actor?.role !== 'technician';
  const [q, setQ] = useState('');
  const [adding, setAdding] = useState(false);
  const [form, setForm] = useState({ name: '', phone: '', email: '', address: '' });

  const needle = q.trim().toLowerCase();
  const filtered = needle
    ? customers.rows.filter((c) => `${c.name} ${c.phone} ${c.address}`.toLowerCase().includes(needle))
    : customers.rows;

  async function add() {
    const ok = await cmd.run('customer.create', { name: form.name.trim(), phone: form.phone.trim(), email: form.email.trim() || undefined, address: form.address.trim() || undefined });
    if (ok) {
      setForm({ name: '', phone: '', email: '', address: '' });
      setAdding(false);
      notify(`${ok.name} added — this is their page; quote them from here.`);
      router.push(`/customer/${ok.id}`);
    }
  }

  return (
    <ScrollView
      contentContainerStyle={styles.screen}
      refreshControl={<RefreshControl refreshing={customers.loading} onRefresh={customers.refresh} tintColor={Colors.navy} />}
    >
      {cmd.error ? <ErrorNote message={cmd.error} onRetry={cmd.clearError} /> : null}
      {customers.error ? <ErrorNote message={customers.error} onRetry={customers.refresh} /> : null}

      <TextInput
        style={styles.search}
        placeholder="Search name, phone, address…"
        placeholderTextColor={Colors.gray}
        value={q}
        onChangeText={setQ}
        accessibilityLabel="Search customers"
      />
      {canEdit && (
        <Button label={adding ? 'Cancel' : '+ New customer'} variant={adding ? 'ghost' : 'secondary'} onPress={() => setAdding((v) => !v)} />
      )}
      {adding && (
        <Card>
          <TextInput style={styles.input} placeholder="Name" placeholderTextColor={Colors.gray} value={form.name} onChangeText={(t) => setForm((f) => ({ ...f, name: t }))} accessibilityLabel="Customer name" />
          <TextInput style={styles.input} placeholder="Phone" placeholderTextColor={Colors.gray} keyboardType="phone-pad" value={form.phone} onChangeText={(t) => setForm((f) => ({ ...f, phone: t }))} accessibilityLabel="Customer phone" />
          <TextInput style={styles.input} placeholder="Email (optional)" placeholderTextColor={Colors.gray} keyboardType="email-address" autoCapitalize="none" value={form.email} onChangeText={(t) => setForm((f) => ({ ...f, email: t }))} accessibilityLabel="Customer email" />
          <TextInput style={styles.input} placeholder="Address" placeholderTextColor={Colors.gray} value={form.address} onChangeText={(t) => setForm((f) => ({ ...f, address: t }))} accessibilityLabel="Customer address" />
          <Button label={cmd.busy ? 'Saving…' : 'Save customer'} onPress={add} disabled={cmd.busy || !form.name.trim() || !form.phone.trim()} />
        </Card>
      )}

      <SectionLabel>{`Customers · ${filtered.length}`}</SectionLabel>
      {customers.loading && customers.rows.length === 0 ? (
        <Loading label="Loading customers…" />
      ) : filtered.length === 0 ? (
        <Empty message={needle ? 'No customers match that search.' : 'No customers yet — convert a lead or add one.'} />
      ) : (
        <Card style={{ paddingVertical: Spacing.xs }}>
          {filtered.map((c, i) => (
            <Pressable
              key={c.id}
              style={[styles.row, i < filtered.length - 1 && styles.rowBorder]}
              onPress={() => router.push(`/customer/${c.id}`)}
              accessibilityRole="button"
              accessibilityLabel={`Open customer ${c.name}`}
            >
              <View style={{ flex: 1 }}>
                <Text style={styles.name}>{c.name}</Text>
                <Text style={styles.meta}>{[c.phone, c.address].filter(Boolean).join(' · ')}</Text>
              </View>
              <Text style={styles.chevron}>›</Text>
            </Pressable>
          ))}
        </Card>
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  screen: { padding: Spacing.lg, paddingBottom: Spacing.xxxl },
  search: {
    borderWidth: 1, borderColor: Colors.line, borderRadius: Radius.md, paddingHorizontal: Spacing.md,
    paddingVertical: 10, fontSize: FontSizes.sm, color: Colors.ink, backgroundColor: Colors.white, marginBottom: Spacing.sm,
  },
  input: {
    borderWidth: 1, borderColor: Colors.line, borderRadius: Radius.md, paddingHorizontal: Spacing.md,
    paddingVertical: 9, fontSize: FontSizes.sm, color: Colors.ink, backgroundColor: Colors.paper, marginBottom: Spacing.sm,
  },
  row: { flexDirection: 'row', alignItems: 'center', paddingVertical: Spacing.sm + 2, paddingHorizontal: Spacing.xs },
  rowBorder: { borderBottomWidth: 1, borderBottomColor: Colors.line },
  name: { fontSize: FontSizes.sm, fontWeight: '800', color: Colors.ink },
  meta: { fontSize: FontSizes.xs, color: Colors.slate, marginTop: 1 },
  chevron: { fontSize: FontSizes.lg, color: Colors.gray, paddingHorizontal: Spacing.xs },
});

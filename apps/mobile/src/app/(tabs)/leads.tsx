/**
 * The LIVE lead inbox — the app's first fully real screen. Rows come from the
 * `lead` table through RLS; capture, convert, and archive go through the
 * commands door and every reader refetches on success. Mirrors the
 * prototype's Leads screen (design source of truth), minus mock data.
 */
import Ionicons from '@expo/vector-icons/Ionicons';
import { useRouter } from 'expo-router';
import React, { useState } from 'react';
import { RefreshControl, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';

import type { LeadRow } from '@field-os/client';

import { useCommand, useSelect } from '@/lib/data';
import { notify } from '@/lib/notice';
import { Colors, FontSizes, Radius, Spacing } from '@/lib/theme';
import { Badge, Button, Card, Empty, ErrorNote, Loading, SectionLabel } from '@/lib/ui';

const SOURCE_ICON: Record<string, keyof typeof Ionicons.glyphMap> = {
  text: 'chatbubble-ellipses', email: 'mail', website: 'globe-outline', phone: 'call', referral: 'people', other: 'ellipse',
};

type Row = LeadRow & { created_at: string };

export default function LeadsScreen() {
  const leads = useSelect<Row>('lead', 'select=*&order=created_at.desc&limit=200');
  const cmd = useCommand();
  const router = useRouter();
  const [showCapture, setShowCapture] = useState(false);
  const [form, setForm] = useState({ name: '', phone: '', trade: '', message: '' });

  const fresh = leads.rows.filter((l) => l.status === 'new' || l.status === 'contacted');
  const handled = leads.rows.filter((l) => l.status === 'converted' || l.status === 'archived');

  async function capture() {
    if (!form.name.trim() || !form.phone.trim()) return;
    const ok = await cmd.run('lead.create', {
      source: 'phone', name: form.name.trim(), phone: form.phone.trim(),
      trade: form.trade.trim() || undefined, message: form.message.trim() || undefined,
    });
    if (ok) {
      setForm({ name: '', phone: '', trade: '', message: '' });
      setShowCapture(false);
      notify(`Lead saved — ${ok.name} is under New below.`);
    }
  }

  async function convert(lead: Row) {
    const out = await cmd.run('lead.convert', { leadId: lead.id });
    if (out) {
      notify(`${lead.name} is a customer now — quote them from here.`);
      router.push(`/customer/${out.customerId}`);
    }
  }

  return (
    <ScrollView
      contentContainerStyle={styles.screen}
      refreshControl={<RefreshControl refreshing={leads.loading} onRefresh={leads.refresh} tintColor={Colors.navy} />}
    >
      <Text style={styles.intro}>Inbound requests land here. Convert one to create the customer (and quote) on the books.</Text>

      {cmd.error ? <ErrorNote message={cmd.error} onRetry={cmd.clearError} /> : null}
      {leads.error ? <ErrorNote message={leads.error} onRetry={leads.refresh} /> : null}

      <Button
        label={showCapture ? 'Cancel' : '+ Capture a phone lead'}
        variant={showCapture ? 'ghost' : 'secondary'}
        onPress={() => setShowCapture((v) => !v)}
      />
      {showCapture && (
        <Card>
          <TextInput style={styles.input} placeholder="Name" placeholderTextColor={Colors.gray} value={form.name} onChangeText={(t) => setForm((f) => ({ ...f, name: t }))} accessibilityLabel="Lead name" />
          <TextInput style={styles.input} placeholder="Phone" placeholderTextColor={Colors.gray} keyboardType="phone-pad" value={form.phone} onChangeText={(t) => setForm((f) => ({ ...f, phone: t }))} accessibilityLabel="Lead phone" />
          <TextInput style={styles.input} placeholder="Trade (HVAC, Plumbing…)" placeholderTextColor={Colors.gray} value={form.trade} onChangeText={(t) => setForm((f) => ({ ...f, trade: t }))} accessibilityLabel="Lead trade" />
          <TextInput style={styles.input} placeholder="What do they need?" placeholderTextColor={Colors.gray} value={form.message} onChangeText={(t) => setForm((f) => ({ ...f, message: t }))} multiline accessibilityLabel="Lead message" />
          <Button label={cmd.busy ? 'Saving…' : 'Save lead'} onPress={capture} disabled={cmd.busy || !form.name.trim() || !form.phone.trim()} />
        </Card>
      )}

      <SectionLabel>{`New · ${fresh.length}`}</SectionLabel>
      {leads.loading && leads.rows.length === 0 ? (
        <Loading label="Loading leads…" />
      ) : fresh.length === 0 ? (
        <Empty message="No new leads right now. Inbound requests will appear here." />
      ) : (
        fresh.map((lead) => (
          <Card key={lead.id}>
            <View style={styles.head}>
              <View style={styles.iconWrap}>
                <Ionicons name={SOURCE_ICON[lead.source] ?? 'ellipse'} size={16} color={Colors.navy} />
              </View>
              <View style={{ flex: 1 }}>
                <Text style={styles.name}>{lead.name}</Text>
                <Text style={styles.meta}>
                  {lead.source}{lead.trade ? ` · ${lead.trade}` : ''} · {new Date(lead.created_at).toLocaleString()}
                </Text>
              </View>
              {lead.status === 'contacted' && <Badge label="Contacted" tone="info" />}
            </View>
            {lead.message ? <Text style={styles.message}>“{lead.message}”</Text> : null}
            <Text style={styles.contact}>{[lead.phone, lead.email].filter(Boolean).join(' · ')}</Text>
            <Button
              label={cmd.busy ? 'Working…' : 'Convert to customer'}
              onPress={() => void convert(lead)}
              disabled={cmd.busy}
            />
            <Button
              label="Archive"
              variant="ghost"
              onPress={() => void cmd.run('lead.archive', { leadId: lead.id }).then((ok) => ok && notify(`Archived — ${lead.name} moved to Handled below.`))}
              disabled={cmd.busy}
            />
          </Card>
        ))
      )}

      {handled.length > 0 && (
        <>
          <SectionLabel>Handled</SectionLabel>
          <Card>
            {handled.map((lead, i) => (
              <View key={lead.id} style={[styles.handledRow, i < handled.length - 1 && styles.rowBorder]}>
                <Ionicons
                  name={lead.status === 'converted' ? 'checkmark-circle' : 'archive-outline'}
                  size={16}
                  color={lead.status === 'converted' ? Colors.success : Colors.gray}
                />
                <View style={{ flex: 1 }}>
                  <Text style={styles.handledName}>{lead.name}</Text>
                  <Text style={styles.meta}>{lead.status === 'converted' ? 'Converted to a customer' : 'Archived'}</Text>
                </View>
              </View>
            ))}
          </Card>
        </>
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  screen: { padding: Spacing.lg, paddingBottom: Spacing.xxxl },
  intro: { fontSize: FontSizes.xs, color: Colors.slate, marginBottom: Spacing.md, lineHeight: 17 },
  head: { flexDirection: 'row', alignItems: 'center', gap: Spacing.sm, marginBottom: Spacing.sm },
  iconWrap: { width: 34, height: 34, borderRadius: Radius.md, backgroundColor: Colors.accentLight, alignItems: 'center', justifyContent: 'center' },
  name: { fontSize: FontSizes.base, fontWeight: '800', color: Colors.ink },
  meta: { fontSize: FontSizes.xs, color: Colors.slate, marginTop: 1 },
  message: { fontSize: FontSizes.sm, color: Colors.ink, fontStyle: 'italic', lineHeight: 20, marginBottom: Spacing.xs },
  contact: { fontSize: FontSizes.xs, color: Colors.slate, marginBottom: Spacing.sm },
  handledRow: { flexDirection: 'row', alignItems: 'center', gap: Spacing.sm, paddingVertical: Spacing.sm },
  rowBorder: { borderBottomWidth: 1, borderBottomColor: Colors.line },
  handledName: { fontSize: FontSizes.sm, fontWeight: '700', color: Colors.ink },
  input: {
    borderWidth: 1, borderColor: Colors.line, borderRadius: Radius.md, paddingHorizontal: Spacing.md,
    paddingVertical: 9, fontSize: FontSizes.sm, color: Colors.ink, backgroundColor: Colors.paper, marginBottom: Spacing.sm,
  },
});

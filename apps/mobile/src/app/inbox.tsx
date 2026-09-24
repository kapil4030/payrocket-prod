/**
 * Inbox — Leads + Messages as ONE door (nav simplification, Kapil Sep 24).
 * A lead is a conversation that hasn't become work yet, and the backend
 * already converges every channel (SMS, missed call, web form, email) into
 * one card per caller — so the app stops splitting them across two tabs.
 * Two segments reuse the existing screens whole: Requests (the lead inbox)
 * and Messages (the thread list). A technician has exactly one thread —
 * their line to the office — so they land straight in Messages, which
 * immediately opens it (MessagesScreen's own redirect).
 */
import React, { useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import LeadsScreen from '@/app/(tabs)/leads';
import MessagesScreen from '@/app/messages';
import { useSelect } from '@/lib/data';
import { useSession } from '@/lib/session-context';
import { Colors, FontSizes, Radius, Spacing } from '@/lib/theme';

export default function InboxScreen() {
  const session = useSession();
  const isTech = session.actor?.role === 'technician';
  const [tab, setTab] = useState<'requests' | 'messages'>('requests');

  // Segment badges mirror the sidebar's: new leads / unread messages.
  const newLeads = useSelect<{ id: string }>('lead', 'select=id&status=eq.new');
  const unread = useSelect<{ id: string }>('message', 'select=id&direction=eq.in&read_at=is.null');

  if (isTech) return <MessagesScreen />;

  const seg = (key: 'requests' | 'messages', label: string, count: number) => (
    <Pressable
      key={key}
      style={[styles.seg, tab === key && styles.segActive]}
      onPress={() => setTab(key)}
      accessibilityRole="tab"
      accessibilityState={{ selected: tab === key }}
      accessibilityLabel={`${label}${count ? `, ${count} waiting` : ''}`}
    >
      <Text style={[styles.segText, tab === key && styles.segTextActive]}>
        {label}{count > 0 ? ` · ${count}` : ''}
      </Text>
    </Pressable>
  );

  return (
    <View style={{ flex: 1 }}>
      <View style={styles.segRow} accessibilityRole="tablist">
        {seg('requests', 'Requests', newLeads.rows.length)}
        {seg('messages', 'Messages', unread.rows.length)}
      </View>
      {tab === 'requests' ? <LeadsScreen /> : <MessagesScreen />}
    </View>
  );
}

const styles = StyleSheet.create({
  segRow: {
    flexDirection: 'row', gap: Spacing.xs, padding: Spacing.sm,
    marginHorizontal: Spacing.lg, marginTop: Spacing.md,
    backgroundColor: Colors.paper, borderRadius: Radius.md, borderWidth: 1, borderColor: Colors.line,
    maxWidth: 760, width: 'auto', alignSelf: 'center', minWidth: 280,
  },
  seg: { flex: 1, paddingVertical: Spacing.sm, borderRadius: Radius.sm, alignItems: 'center', minHeight: 44, justifyContent: 'center' },
  segActive: { backgroundColor: Colors.white, borderWidth: 1, borderColor: Colors.line },
  segText: { fontSize: FontSizes.sm, fontWeight: '700', color: Colors.slate },
  segTextActive: { color: Colors.ink },
});

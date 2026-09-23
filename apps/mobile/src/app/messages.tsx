/**
 * Messages — docs/18 "Messages [badge: unread]" on the thread backend Fable
 * shipped (0011 + message.send/list/markRead). A thread is a counterpart:
 * a CUSTOMER (SMS both ways — replies to texted quotes/reminders land here)
 * or a TECHNICIAN (in-app, office ↔ one tech). Staff see every thread; a
 * technician has exactly one — their line to the office — so they go
 * straight into it.
 */
import React, { useEffect, useMemo, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { useRouter } from 'expo-router';

import { initials, threadHref, when } from '@/components/messages-shared';
import { useSelect } from '@/lib/data';
import { useSession } from '@/lib/session-context';
import { Colors, FontSizes, Radius, Spacing } from '@/lib/theme';
import { Badge, Card, Empty, ErrorNote, Loading, SectionLabel } from '@/lib/ui';

interface MsgRow { id: string; customer_id: string | null; tech_user_id: string | null; direction: 'in' | 'out'; body: string; created_at: string; read_at: string | null }
interface Person { id: string; name: string; phone?: string; role?: string }

export default function MessagesScreen() {
  const router = useRouter();
  const session = useSession();
  const me = session.actor;
  const isTech = me?.role === 'technician';

  useEffect(() => {
    if (isTech && me?.actorId) router.replace(threadHref({ techUserId: me.actorId }) as never);
  }, [isTech, me?.actorId, router]);

  const msgs = useSelect<MsgRow>('message', 'select=id,customer_id,tech_user_id,direction,body,created_at,read_at&order=created_at.desc&limit=500');
  const customers = useSelect<Person>('customer', 'select=id,name,phone&order=name');
  const team = useSelect<Person>('app_user', "select=id,name,role&role=in.(technician,dispatcher,owner)&order=name");
  const [q, setQ] = useState('');

  // New texts arrive without a navigation — poll gently while the inbox is open.
  useEffect(() => {
    const t = setInterval(() => msgs.refresh(), 15000);
    return () => clearInterval(t);
  }, [msgs.refresh]);

  const names = useMemo(() => {
    const m = new Map<string, string>();
    customers.rows.forEach((c) => m.set(`c:${c.id}`, c.name));
    team.rows.forEach((u) => m.set(`t:${u.id}`, u.name));
    return m;
  }, [customers.rows, team.rows]);

  const threads = useMemo(() => {
    const by = new Map<string, { key: string; customerId: string | null; techUserId: string | null; last: MsgRow; unread: number }>();
    for (const r of msgs.rows) { // newest first
      const key = r.customer_id ? `c:${r.customer_id}` : `t:${r.tech_user_id}`;
      const t = by.get(key) ?? { key, customerId: r.customer_id, techUserId: r.tech_user_id, last: r, unread: 0 };
      if (r.direction === 'in' && !r.read_at) t.unread += 1;
      by.set(key, t);
    }
    return [...by.values()];
  }, [msgs.rows]);

  if (isTech) return <Loading label="Opening your line to the office…" />;

  const needle = q.trim().toLowerCase();
  const inThread = new Set(threads.map((t) => t.key));
  const startable = needle.length < 2 ? [] : [
    ...customers.rows.filter((c) => c.name.toLowerCase().includes(needle) && !inThread.has(`c:${c.id}`)).map((c) => ({ key: `c:${c.id}`, name: c.name, sub: c.phone ? `Customer · texts ${c.phone}` : 'Customer · no phone on file', href: threadHref({ customerId: c.id }) })),
    ...team.rows.filter((u) => u.role === 'technician' && u.name.toLowerCase().includes(needle) && !inThread.has(`t:${u.id}`)).map((u) => ({ key: `t:${u.id}`, name: u.name, sub: 'Technician · in-app', href: threadHref({ techUserId: u.id }) })),
  ].slice(0, 8);
  const shown = needle ? threads.filter((t) => (names.get(t.key) ?? '').toLowerCase().includes(needle)) : threads;

  return (
    <ScrollView contentContainerStyle={styles.screen}>
      {msgs.error ? <ErrorNote message={msgs.error} onRetry={msgs.refresh} /> : null}
      <TextInput
        style={styles.search} value={q} onChangeText={setQ} placeholder="Search or start a conversation…"
        placeholderTextColor={Colors.gray} accessibilityLabel="Search conversations"
      />
      {startable.length > 0 ? (
        <>
          <SectionLabel>Start a conversation</SectionLabel>
          <Card>
            {startable.map((s, i) => (
              <Pressable key={s.key} style={[styles.row, i < startable.length - 1 && styles.rowBorder]} onPress={() => router.push(s.href as never)} accessibilityRole="button" accessibilityLabel={`Message ${s.name}`}>
                <View style={styles.avatar}><Text style={styles.avatarText}>{initials(s.name)}</Text></View>
                <View style={{ flex: 1 }}><Text style={styles.name}>{s.name}</Text><Text style={styles.meta}>{s.sub}</Text></View>
              </Pressable>
            ))}
          </Card>
        </>
      ) : null}

      <SectionLabel>{`Conversations · ${shown.length}`}</SectionLabel>
      {msgs.loading && threads.length === 0 ? (
        <Loading label="Loading messages…" />
      ) : shown.length === 0 ? (
        <Empty message={needle ? 'No conversation matches — pick someone above to start one.' : "No messages yet. Customer replies to your texts land here, and so do notes from your techs. Search a name to start one."} />
      ) : (
        <Card>
          {shown.map((t, i) => {
            const name = names.get(t.key) ?? (t.customerId ? 'Customer' : 'Teammate');
            return (
              <Pressable key={t.key} style={[styles.row, i < shown.length - 1 && styles.rowBorder]} onPress={() => router.push(threadHref(t) as never)} accessibilityRole="button" accessibilityLabel={`Open conversation with ${name}${t.unread ? `, ${t.unread} unread` : ''}`}>
                <View style={styles.avatar}><Text style={styles.avatarText}>{initials(name)}</Text></View>
                <View style={{ flex: 1, minWidth: 0 }}>
                  <View style={styles.topLine}>
                    <Text style={[styles.name, t.unread > 0 && { color: Colors.navy }]} numberOfLines={1}>{name}</Text>
                    <Text style={styles.time}>{when(t.last.created_at)}</Text>
                  </View>
                  <View style={styles.topLine}>
                    <Text style={[styles.preview, t.unread > 0 && styles.previewUnread]} numberOfLines={1}>
                      {t.last.direction === 'out' ? 'You: ' : ''}{t.last.body}
                    </Text>
                    {t.unread > 0 ? <Badge label={String(t.unread)} tone="warning" /> : t.techUserId ? <Text style={styles.chan}>in-app</Text> : <Text style={styles.chan}>SMS</Text>}
                  </View>
                </View>
              </Pressable>
            );
          })}
        </Card>
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  screen: { padding: Spacing.lg, paddingBottom: Spacing.xxxl, maxWidth: 760, width: '100%', alignSelf: 'center' },
  search: { backgroundColor: Colors.white, borderWidth: 1, borderColor: Colors.line, borderRadius: Radius.md, paddingHorizontal: Spacing.md, paddingVertical: Spacing.sm + 2, fontSize: FontSizes.base, color: Colors.ink },
  row: { flexDirection: 'row', alignItems: 'center', gap: Spacing.md, paddingVertical: Spacing.md },
  rowBorder: { borderBottomWidth: 1, borderBottomColor: Colors.line },
  avatar: { width: 40, height: 40, borderRadius: 20, backgroundColor: Colors.navy, alignItems: 'center', justifyContent: 'center' },
  avatarText: { color: Colors.white, fontWeight: '800', fontSize: FontSizes.sm },
  topLine: { flexDirection: 'row', alignItems: 'center', gap: Spacing.sm },
  name: { flex: 1, fontSize: FontSizes.base, fontWeight: '700', color: Colors.ink },
  time: { fontSize: FontSizes.xs, color: Colors.slate },
  preview: { flex: 1, fontSize: FontSizes.sm, color: Colors.slate, marginTop: 2 },
  previewUnread: { color: Colors.ink, fontWeight: '600' },
  meta: { fontSize: FontSizes.xs, color: Colors.slate, marginTop: 2 },
  chan: { fontSize: FontSizes.xs, color: Colors.gray },
});

/**
 * One conversation — /thread?customerId=… (SMS both ways) or ?techUserId=…
 * (in-app, office ↔ technician). Reads through message.list, not a raw
 * select, so the server's thread authz (a tech only ever sees their own line)
 * is the one that applies. Marks the other side read on open, polls while open.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { KeyboardAvoidingView, Platform, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { Stack, useLocalSearchParams } from 'expo-router';

import { isMine, when } from '@/components/messages-shared';
import { useCommand, useSelect } from '@/lib/data';
import { useSession, useSessionStore } from '@/lib/session-context';
import { Colors, FontSizes, Radius, Spacing } from '@/lib/theme';
import { Button, Empty, ErrorNote, Loading } from '@/lib/ui';

interface MsgRow { id: string; direction: 'in' | 'out'; channel: 'sms' | 'app'; sender_id: string; body: string; created_at: string }

export default function ThreadScreen() {
  const params = useLocalSearchParams<{ customerId?: string; techUserId?: string }>();
  const customerId = params.customerId || undefined;
  const techUserId = customerId ? undefined : params.techUserId || undefined;
  const key = customerId ? { customerId } : { techUserId: techUserId ?? '' };
  const session = useSession();
  const store = useSessionStore();
  const viewerIsTech = session.actor?.role === 'technician';
  const cmd = useCommand();

  const customer = useSelect<{ id: string; name: string; phone: string }>('customer', `id=eq.${customerId ?? 'none'}&select=id,name,phone`);
  const person = useSelect<{ id: string; name: string }>('app_user', `id=eq.${techUserId ?? 'none'}&select=id,name`);
  const team = useSelect<{ id: string; name: string }>('app_user', 'select=id,name');
  const title = viewerIsTech ? 'The office' : customerId ? customer.rows[0]?.name ?? 'Customer' : person.rows[0]?.name ?? 'Technician';

  const [rows, setRows] = useState<MsgRow[] | null>(null);
  const [loadErr, setLoadErr] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const scroll = useRef<ScrollView>(null);

  const load = useCallback(async () => {
    if (session.status !== 'signed_in' || (!customerId && !techUserId)) return;
    try {
      const out = await store.client().command('message.list', key);
      setRows(out as MsgRow[]);
      setLoadErr(null);
    } catch (e) {
      setLoadErr(e instanceof Error ? e.message : 'Could not load the conversation');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [store, session.status, customerId, techUserId]);

  useEffect(() => {
    void load();
    if (session.status === 'signed_in' && (customerId || techUserId)) {
      void store.client().command('message.markRead', key).catch(() => undefined);
    }
    const t = setInterval(() => void load(), 8000);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [load]);

  useEffect(() => { scroll.current?.scrollToEnd({ animated: false }); }, [rows?.length]);

  async function send() {
    const body = draft.trim();
    if (!body) return;
    const ok = await cmd.run('message.send', { ...key, body });
    if (ok) { setDraft(''); void load(); }
  }

  const nameOf = (id: string) => (id === '' ? 'Assistant' : team.rows.find((u) => u.id === id)?.name ?? '');
  const noPhone = !!customerId && customer.rows[0] && !customer.rows[0].phone;

  return (
    <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <Stack.Screen options={{ title }} />
      <ScrollView ref={scroll} style={{ flex: 1 }} contentContainerStyle={styles.list}>
        <Text style={styles.channelNote}>
          {customerId
            ? customer.rows[0]?.phone ? `Texts go to ${customer.rows[0].phone} — their replies land here.` : ' '
            : viewerIsTech ? 'Your line to the office. Everyone in the office sees it.' : 'In-app — shows up on their phone in Payrocket.'}
        </Text>
        {loadErr ? <ErrorNote message={loadErr} onRetry={() => void load()} /> : null}
        {rows === null && !loadErr ? <Loading label="Loading the conversation…" /> : null}
        {rows && rows.length === 0 ? <Empty message={viewerIsTech ? 'Nothing yet — send the office a note.' : 'No messages yet — say hello.'} /> : null}
        {rows?.map((m) => {
          const mine = isMine(m.direction, viewerIsTech);
          const who = m.direction === 'out' ? nameOf(m.sender_id) : ''; // which staffer (or the assistant) wrote it
          return (
            <View key={m.id} style={[styles.bubbleRow, mine ? styles.right : styles.left]}>
              <View style={[styles.bubble, mine ? styles.mine : styles.theirs]}>
                <Text style={[styles.body, mine && { color: Colors.white }]}>{m.body}</Text>
              </View>
              <Text style={styles.stamp}>{[who, when(m.created_at)].filter(Boolean).join(' · ')}</Text>
            </View>
          );
        })}
      </ScrollView>
      {cmd.error ? <View style={{ paddingHorizontal: Spacing.lg }}><ErrorNote message={cmd.error} onRetry={cmd.clearError} /></View> : null}
      <View style={styles.composer}>
        {noPhone ? (
          <Text style={styles.channelNote}>This customer has no phone on file — add one on their page to text them.</Text>
        ) : (
          <>
            <TextInput
              style={styles.input} value={draft} onChangeText={setDraft} multiline
              placeholder={customerId ? 'Text the customer…' : 'Write a message…'} placeholderTextColor={Colors.gray}
              accessibilityLabel="Message"
              onKeyPress={(e) => {
                const ne = e.nativeEvent as unknown as { key: string; shiftKey?: boolean };
                if (Platform.OS === 'web' && ne.key === 'Enter' && !ne.shiftKey) { (e as unknown as { preventDefault: () => void }).preventDefault(); void send(); }
              }}
            />
            <Button label={cmd.busy ? 'Sending…' : 'Send'} disabled={cmd.busy || !draft.trim()} onPress={() => void send()} />
          </>
        )}
      </View>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  list: { padding: Spacing.lg, paddingBottom: Spacing.xl, maxWidth: 760, width: '100%', alignSelf: 'center' },
  channelNote: { fontSize: FontSizes.xs, color: Colors.slate, textAlign: 'center', marginBottom: Spacing.md },
  bubbleRow: { marginBottom: Spacing.sm, maxWidth: '82%' },
  left: { alignSelf: 'flex-start', alignItems: 'flex-start' },
  right: { alignSelf: 'flex-end', alignItems: 'flex-end' },
  bubble: { borderRadius: Radius.lg, paddingHorizontal: Spacing.md, paddingVertical: Spacing.sm },
  mine: { backgroundColor: Colors.navy, borderBottomRightRadius: 4 },
  theirs: { backgroundColor: Colors.white, borderBottomLeftRadius: 4, borderWidth: 1, borderColor: Colors.line },
  body: { fontSize: FontSizes.base, color: Colors.ink, lineHeight: 21 },
  stamp: { fontSize: 11, color: Colors.gray, marginTop: 2, marginHorizontal: 4 },
  composer: { flexDirection: 'row', alignItems: 'flex-end', gap: Spacing.sm, padding: Spacing.md, borderTopWidth: 1, borderTopColor: Colors.line, backgroundColor: Colors.white },
  input: { flex: 1, minHeight: 42, maxHeight: 120, borderWidth: 1, borderColor: Colors.line, borderRadius: Radius.md, paddingHorizontal: Spacing.md, paddingVertical: Spacing.sm, fontSize: FontSizes.base, color: Colors.ink, backgroundColor: Colors.paper },
});

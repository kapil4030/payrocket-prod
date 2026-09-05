/**
 * The success voice. Errors already have ErrorNote; this is its counterpart:
 * every command that changes something SAYS what changed, in one plain
 * sentence, so no tap ends in silence (the "no dead ends" rule). One host at
 * the root; screens call notify('Lead saved — it’s under New.').
 * Pure in-memory + timers; no native deps, works identically on web.
 */
import React, { useEffect, useState } from 'react';
import { Platform, Pressable, StyleSheet, Text, View } from 'react-native';

import { Colors, FontSizes, Radius, Spacing } from './theme';

interface NoticeMsg { id: number; text: string }

const listeners = new Set<(n: NoticeMsg) => void>();
let seq = 0;

/** Announce a completed action. Keep it concrete: what happened, where it went. */
export function notify(text: string): void {
  const n = { id: ++seq, text };
  listeners.forEach((l) => l(n));
}

const SHOW_MS = 4200;

/** Mounted once in the root layout; stacks up to 3, newest last, tap to dismiss. */
export function NoticeHost() {
  const [items, setItems] = useState<NoticeMsg[]>([]);

  useEffect(() => {
    const on = (n: NoticeMsg) => {
      setItems((cur) => [...cur.slice(-2), n]);
      const t = setTimeout(() => setItems((cur) => cur.filter((x) => x.id !== n.id)), SHOW_MS);
      return t;
    };
    const wrapped = (n: NoticeMsg) => void on(n);
    listeners.add(wrapped);
    return () => { listeners.delete(wrapped); };
  }, []);

  if (items.length === 0) return null;
  return (
    <View pointerEvents="box-none" style={styles.host} accessibilityLiveRegion="polite">
      {items.map((n) => (
        <Pressable
          key={n.id}
          style={styles.notice}
          onPress={() => setItems((cur) => cur.filter((x) => x.id !== n.id))}
          accessibilityRole="alert"
          accessibilityLabel={n.text}
        >
          <Text style={styles.check}>✓</Text>
          <Text style={styles.text}>{n.text}</Text>
        </Pressable>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  host: {
    position: 'absolute', left: Spacing.md, right: Spacing.md,
    bottom: Platform.OS === 'web' ? 70 : 90, gap: Spacing.xs, zIndex: 1000, alignItems: 'center',
  },
  notice: {
    flexDirection: 'row', alignItems: 'center', gap: Spacing.sm, maxWidth: 480, width: '100%',
    backgroundColor: Colors.ink, borderRadius: Radius.md, paddingVertical: Spacing.sm + 2, paddingHorizontal: Spacing.md,
    shadowColor: '#000', shadowOpacity: 0.25, shadowRadius: 10, shadowOffset: { width: 0, height: 4 }, elevation: 6,
  },
  check: { color: Colors.success, fontWeight: '900', fontSize: FontSizes.base },
  text: { color: Colors.white, fontSize: FontSizes.sm, fontWeight: '600', flex: 1, lineHeight: 19 },
});

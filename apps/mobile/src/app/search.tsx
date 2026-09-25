// Global search (docs/19 #18) — one box over customers, leads, quotes, jobs
// and invoices via the shipped `search.query` command (server-side, RLS-scoped,
// 5 hits per type). Opened from the sidebar, the phone header, or ⌘K / Ctrl+K.
import { useLocalSearchParams, useRouter } from 'expo-router';
import React, { useEffect, useRef, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';

import { useSessionStore } from '@/lib/session-context';
import { Colors, FontSizes, Radius, Spacing } from '@/lib/theme';
import { Badge, Card } from '@/lib/ui';

type HitType = 'customer' | 'lead' | 'estimate' | 'job' | 'invoice';
interface Hit { type: HitType; id: string; title: string; subtitle: string; status: string }

const GROUPS: { type: HitType; label: string }[] = [
  { type: 'customer', label: 'Customers' },
  { type: 'lead', label: 'Requests' },
  { type: 'job', label: 'Jobs' },
  { type: 'estimate', label: 'Quotes' },
  { type: 'invoice', label: 'Invoices' },
];

function hrefFor(h: { type: HitType; id: string }): string {
  switch (h.type) {
    case 'customer': return `/customer/${h.id}`;
    case 'job': return `/job/${h.id}`;
    case 'estimate': return `/estimate/${h.id}`;
    case 'invoice': return `/invoice/${h.id}`;
    case 'lead': return '/inbox';
  }
}

export default function SearchScreen() {
  const { q: initial } = useLocalSearchParams<{ q?: string }>();
  const router = useRouter();
  const store = useSessionStore();
  const [q, setQ] = useState(initial ?? '');
  const [hits, setHits] = useState<Hit[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [active, setActive] = useState(0);
  const seq = useRef(0);

  useEffect(() => {
    const term = q.trim();
    if (term.length < 2) { setHits(null); setError(null); return undefined; }
    const mine = ++seq.current;
    const t = setTimeout(() => {
      store.client().command('search.query', { q: term })
        .then((r) => { if (mine === seq.current) { setHits(r.hits as Hit[]); setError(null); setActive(0); } })
        .catch((e: unknown) => { if (mine === seq.current) setError(e instanceof Error ? e.message : 'Search failed'); });
    }, 200);
    return () => clearTimeout(t);
  }, [q, store]);

  const flat = GROUPS.flatMap((g) => (hits ?? []).filter((h) => h.type === g.type));
  const open = (h: Hit) => router.push(hrefFor(h) as never);

  return (
    <ScrollView contentContainerStyle={styles.screen} keyboardShouldPersistTaps="handled">
      <TextInput
        value={q}
        onChangeText={setQ}
        autoFocus
        placeholder="Search customers, jobs, quotes, invoices, phone numbers…"
        placeholderTextColor={Colors.gray}
        accessibilityLabel="Search"
        style={styles.input}
        returnKeyType="go"
        onSubmitEditing={() => { if (flat[active]) open(flat[active]); }}
        onKeyPress={(e) => {
          const k = (e.nativeEvent as { key?: string }).key;
          if (k === 'ArrowDown') setActive((i) => Math.min(i + 1, Math.max(flat.length - 1, 0)));
          if (k === 'ArrowUp') setActive((i) => Math.max(i - 1, 0));
        }}
      />
      {q.trim().length > 0 && q.trim().length < 2 ? <Text style={styles.hint}>Keep typing…</Text> : null}
      {error ? <Text style={[styles.hint, { color: Colors.danger }]}>{error}</Text> : null}
      {hits && hits.length === 0 ? <Text style={styles.hint}>Nothing matches “{q.trim()}”.</Text> : null}
      {!hits && !error && q.trim().length === 0 ? (
        <Text style={styles.hint}>Tip: press ⌘K (Ctrl+K) from anywhere to jump here. Search by name, address, phone digits or title.</Text>
      ) : null}

      {GROUPS.map((g) => {
        const rows = (hits ?? []).filter((h) => h.type === g.type);
        if (rows.length === 0) return null;
        return (
          <View key={g.type}>
            <Text style={styles.group} accessibilityRole="header">{g.label}</Text>
            <Card>
              {rows.map((h) => {
                const idx = flat.indexOf(h);
                return (
                  <Pressable
                    key={`${h.type}-${h.id}`}
                    onPress={() => open(h)}
                    accessibilityRole="link"
                    accessibilityLabel={`${g.label.replace(/s$/, '')}: ${h.title}`}
                    style={({ pressed }) => [styles.row, (pressed || idx === active) && styles.rowOn]}
                  >
                    <View style={{ flex: 1, minWidth: 0 }}>
                      <Text style={styles.title} numberOfLines={1}>{h.title}</Text>
                      {h.subtitle ? <Text style={styles.sub} numberOfLines={1}>{h.subtitle}</Text> : null}
                    </View>
                    {h.status ? <Badge label={h.status} /> : null}
                  </Pressable>
                );
              })}
            </Card>
          </View>
        );
      })}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  screen: { padding: Spacing.lg, paddingBottom: Spacing.xxxl, maxWidth: 720, width: '100%', alignSelf: 'center' },
  input: {
    borderWidth: 1, borderColor: Colors.line, borderRadius: Radius.md, backgroundColor: Colors.white,
    paddingHorizontal: Spacing.md, minHeight: 48, fontSize: FontSizes.base, color: Colors.ink,
  },
  hint: { color: Colors.slate, marginTop: Spacing.md },
  group: {
    fontSize: FontSizes.xs, fontWeight: '700', color: Colors.gray, textTransform: 'uppercase',
    letterSpacing: 0.8, marginTop: Spacing.lg, marginBottom: Spacing.xs,
  },
  row: { flexDirection: 'row', alignItems: 'center', gap: Spacing.sm, paddingVertical: Spacing.sm, paddingHorizontal: Spacing.xs, borderRadius: Radius.md, minHeight: 44 },
  rowOn: { backgroundColor: Colors.paper },
  title: { fontSize: FontSizes.base, fontWeight: '600', color: Colors.ink },
  sub: { fontSize: FontSizes.sm, color: Colors.slate, marginTop: 1 },
});

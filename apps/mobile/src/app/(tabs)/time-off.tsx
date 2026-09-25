/**
 * Time off — "I'm out those days" on timeOff.add/remove/list (0012). A
 * technician manages their own; owner/dispatcher can mark anyone out. Dispatch
 * already honors these server-side (no booking into them, suggestions skip
 * them, planWeek drops all-out days) — this is the missing way to say so.
 */
import React, { useMemo, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';

import { useCommand, useSelect } from '@/lib/data';
import { notify } from '@/lib/notice';
import { useSession } from '@/lib/session-context';
import { Colors, FontSizes, Radius, Spacing } from '@/lib/theme';
import { Button, Card, Empty, ErrorNote, Loading, SectionLabel } from '@/lib/ui';

interface OffRow { id: string; user_id: string; start_date: string; end_date: string; reason: string }
interface Person { id: string; name: string; role: string }

const iso = (d: Date) => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
const addDays = (d: Date, n: number) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
const DATE = /^\d{4}-\d{2}-\d{2}$/;

function pretty(a: string, b: string): string {
  const f = (s: string) => new Date(`${s}T12:00:00`).toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' });
  return a === b ? f(a) : `${f(a)} – ${f(b)}`;
}

export default function TimeOffScreen() {
  const session = useSession();
  const me = session.actor;
  const isTech = me?.role === 'technician';
  const today = iso(new Date());
  const off = useSelect<OffRow>('time_off', `select=id,user_id,start_date,end_date,reason&end_date=gte.${today}&order=start_date`);
  const team = useSelect<Person>('app_user', "select=id,name,role&role=in.(technician,dispatcher,owner)&order=name");
  const cmd = useCommand();

  const tomorrow = iso(addDays(new Date(), 1));
  const [who, setWho] = useState<string | null>(null);
  const [start, setStart] = useState(tomorrow);
  const [end, setEnd] = useState(tomorrow);
  const [reason, setReason] = useState('');

  const people = useMemo(() => team.rows.filter((p) => p.role !== 'customer'), [team.rows]);
  const name = (id: string) => people.find((p) => p.id === id)?.name ?? 'Teammate';
  const target = isTech ? me?.actorId ?? '' : who ?? me?.actorId ?? '';
  const rows = isTech ? off.rows.filter((r) => r.user_id === me?.actorId) : off.rows;
  const valid = DATE.test(start) && DATE.test(end) && end >= start && start >= today;

  function quick(n: number, len = 1) { const s = iso(addDays(new Date(), n)); setStart(s); setEnd(iso(addDays(new Date(), n + len - 1))); }

  async function add() {
    if (!valid) return;
    const ok = await cmd.run('timeOff.add', { userId: target, startDate: start, endDate: end, reason: reason.trim() || undefined });
    if (ok) {
      notify(`${target === me?.actorId ? "You're" : `${name(target)} is`} marked out ${pretty(start, end)} — nobody gets booked into it.`);
      setReason(''); off.refresh();
    }
  }
  async function remove(r: OffRow) {
    const ok = await cmd.run('timeOff.remove', { timeOffId: r.id });
    if (ok !== null) { notify('Time off removed — they can be booked those days again.'); off.refresh(); }
  }

  return (
    <ScrollView contentContainerStyle={styles.screen}>
      {cmd.error ? <ErrorNote message={cmd.error} onRetry={cmd.clearError} /> : null}
      <SectionLabel>{isTech ? 'Mark yourself out' : 'Mark someone out'}</SectionLabel>
      <Card>
        {!isTech ? (
          <View style={styles.chips}>
            {people.map((p) => {
              const sel = target === p.id;
              return (
                <Pressable key={p.id} onPress={() => setWho(p.id)} style={[styles.chip, sel && styles.chipOn]} accessibilityRole="button" accessibilityState={{ selected: sel }} accessibilityLabel={`Time off for ${p.name}`}>
                  <Text style={[styles.chipText, sel && { color: Colors.white }]}>{p.id === me?.actorId ? `${p.name} (you)` : p.name}</Text>
                </Pressable>
              );
            })}
          </View>
        ) : null}
        <View style={styles.chips}>
          {[['Tomorrow', 1, 1], ['Next 3 days', 1, 3], ['Next week', 7 - ((new Date().getDay() + 6) % 7), 5]].map(([l, n, len]) => (
            <Pressable key={l as string} onPress={() => quick(n as number, len as number)} style={styles.chipGhost} accessibilityRole="button">
              <Text style={styles.chipText}>{l as string}</Text>
            </Pressable>
          ))}
        </View>
        <View style={styles.dates}>
          <View style={{ flex: 1 }}>
            <Text style={styles.label}>First day out</Text>
            <TextInput style={styles.input} value={start} onChangeText={(t) => { setStart(t); if (DATE.test(t) && t > end) setEnd(t); }} placeholder="YYYY-MM-DD" placeholderTextColor={Colors.gray} accessibilityLabel="First day out" />
          </View>
          <View style={{ flex: 1 }}>
            <Text style={styles.label}>Last day out</Text>
            <TextInput style={styles.input} value={end} onChangeText={setEnd} placeholder="YYYY-MM-DD" placeholderTextColor={Colors.gray} accessibilityLabel="Last day out" />
          </View>
        </View>
        <Text style={styles.label}>Reason (optional — only the office sees it)</Text>
        <TextInput style={styles.input} value={reason} onChangeText={setReason} placeholder="Vacation, doctor, training…" placeholderTextColor={Colors.gray} accessibilityLabel="Reason" />
        {DATE.test(start) && DATE.test(end) && !valid ? <Text style={styles.warn}>{end < start ? 'The last day is before the first.' : "Pick today or later."}</Text> : null}
        <Button label={cmd.busy ? 'Saving…' : DATE.test(start) && DATE.test(end) && valid ? `Mark out ${pretty(start, end)}` : 'Mark out'} disabled={!valid || cmd.busy || !target} onPress={() => void add()} />
      </Card>

      <SectionLabel>{`Coming up · ${rows.length}`}</SectionLabel>
      {off.error ? <ErrorNote message={off.error} onRetry={off.refresh} /> : null}
      {off.loading && rows.length === 0 ? <Loading label="Loading time off…" /> : rows.length === 0 ? (
        <Empty message={isTech ? "You're not marked out any upcoming days." : 'Nobody is marked out. Add a block above — dispatch and the week planner work around it.'} />
      ) : (
        <Card>
          {rows.map((r, i) => (
            <View key={r.id} style={[styles.row, i < rows.length - 1 && styles.rowBorder]}>
              <View style={{ flex: 1 }}>
                <Text style={styles.name}>{isTech ? pretty(r.start_date, r.end_date) : name(r.user_id)}</Text>
                <Text style={styles.meta}>{isTech ? r.reason || 'Time off' : `${pretty(r.start_date, r.end_date)}${r.reason ? ` · ${r.reason}` : ''}`}</Text>
              </View>
              <Button label="Remove" variant="ghost" disabled={cmd.busy} onPress={() => void remove(r)} />
            </View>
          ))}
        </Card>
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  screen: { padding: Spacing.lg, paddingBottom: Spacing.xxxl, maxWidth: 760, width: '100%', alignSelf: 'center' },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.xs, marginBottom: Spacing.sm },
  chip: { borderWidth: 1, borderColor: Colors.line, borderRadius: Radius.pill, paddingHorizontal: Spacing.md, paddingVertical: 6, backgroundColor: Colors.white },
  chipOn: { backgroundColor: Colors.navy, borderColor: Colors.navy },
  chipGhost: { borderWidth: 1, borderColor: Colors.line, borderRadius: Radius.pill, paddingHorizontal: Spacing.md, paddingVertical: 6, backgroundColor: Colors.paper },
  chipText: { fontSize: FontSizes.sm, color: Colors.ink, fontWeight: '600' },
  dates: { flexDirection: 'row', gap: Spacing.sm },
  label: { fontSize: FontSizes.xs, color: Colors.slate, fontWeight: '700', marginTop: Spacing.sm, marginBottom: 4 },
  input: { borderWidth: 1, borderColor: Colors.line, borderRadius: Radius.md, paddingHorizontal: Spacing.md, paddingVertical: Spacing.sm, fontSize: FontSizes.base, color: Colors.ink, backgroundColor: Colors.paper },
  warn: { color: Colors.danger, fontSize: FontSizes.sm, marginTop: Spacing.sm },
  row: { flexDirection: 'row', alignItems: 'center', gap: Spacing.sm, paddingVertical: Spacing.sm },
  rowBorder: { borderBottomWidth: 1, borderBottomColor: Colors.line },
  name: { fontSize: FontSizes.base, fontWeight: '700', color: Colors.ink },
  meta: { fontSize: FontSizes.sm, color: Colors.slate, marginTop: 2 },
});

/**
 * My hours — docs/15 P1.7. "The profit math already assumes labor hours, but
 * there's no way to clock them" was only half true: job/[id]'s clock in/out
 * already writes clock_in_at/clock_out_at per assignment. What was actually
 * missing is a rolled-up view of that — this reads the same job_with_assignees
 * rows the board does and totals YOUR hours from them. No new backend: the
 * data already exists, this just adds it up. (A real time-off/availability
 * calendar is a separate, new table — logged in HANDOFF, not built here.)
 */
import React from 'react';

import { ScrollView, StyleSheet, Text, View } from 'react-native';

import { fmtDay } from '@/lib/dates';
import { useSelect } from '@/lib/data';
import { useSession } from '@/lib/session-context';
import { Colors, FontSizes, Spacing } from '@/lib/theme';
import { Badge, Card, Empty, ErrorNote, Loading, SectionLabel } from '@/lib/ui';
import { t } from '@/lib/i18n';

interface HoursRow {
  id: string;
  title: string;
  customer_name: string;
  date: string | null;
  assignees: { user_id: string; name: string; clock_in_at: string | null; clock_out_at: string | null }[];
}

function startOfWeek(d: Date): string {
  const day = d.getDay(); // 0=Sun
  const monday = new Date(d);
  monday.setDate(d.getDate() - ((day + 6) % 7));
  return monday.toISOString().slice(0, 10);
}

function hoursBetween(startIso: string, endIso: string): number {
  return Math.max(0, (new Date(endIso).getTime() - new Date(startIso).getTime()) / 3_600_000);
}

export default function TimesheetsScreen() {
  const session = useSession();
  const me = session.actor;
  const board = useSelect<HoursRow>('job_with_assignees', 'select=id,title,customer_name,date,assignees&order=date.desc.nullslast');

  const shifts = board.rows
    .map((j) => {
      const mine = j.assignees.find((a) => a.user_id === me?.actorId);
      if (!mine || !mine.clock_in_at) return null;
      const onClock = !mine.clock_out_at;
      const hours = onClock ? hoursBetween(mine.clock_in_at, new Date().toISOString()) : hoursBetween(mine.clock_in_at, mine.clock_out_at!);
      return { job: j, clockIn: mine.clock_in_at, clockOut: mine.clock_out_at, onClock, hours };
    })
    .filter((s): s is NonNullable<typeof s> => s !== null);

  const weekStart = startOfWeek(new Date());
  const thisWeek = shifts.filter((s) => (s.job.date ?? s.clockIn.slice(0, 10)) >= weekStart);
  const weekTotal = thisWeek.reduce((sum, s) => sum + s.hours, 0);
  const allTotal = shifts.reduce((sum, s) => sum + s.hours, 0);

  return (
    <ScrollView contentContainerStyle={styles.screen}>
      {board.error ? <ErrorNote message={board.error} onRetry={board.refresh} /> : null}

      <Card>
        <View style={styles.totalsRow}>
          <View style={{ flex: 1 }}>
            <Text style={styles.totalNum}>{weekTotal.toFixed(1)}h</Text>
            <Text style={styles.totalLabel}>{t('timesheets.thisWeek')}</Text>
          </View>
          <View style={{ flex: 1 }}>
            <Text style={styles.totalNum}>{allTotal.toFixed(1)}h</Text>
            <Text style={styles.totalLabel}>{t('timesheets.allTime')}</Text>
          </View>
        </View>
      </Card>

      <SectionLabel>{t('timesheets.shifts', { n: shifts.length })}</SectionLabel>
      {board.loading && shifts.length === 0 ? (
        <Loading label={t('timesheets.loading')} />
      ) : shifts.length === 0 ? (
        <Empty message={t('timesheets.empty')} />
      ) : (
        <Card style={{ paddingVertical: Spacing.xs }}>
          {shifts.map((s, i) => (
            <View key={s.job.id + s.clockIn} style={[styles.row, i < shifts.length - 1 && styles.rowBorder]}>
              <View style={{ flex: 1 }}>
                <Text style={styles.rowTitle}>{s.job.title}</Text>
                <Text style={styles.meta}>
                  {s.job.customer_name}{s.job.date ? ` · ${fmtDay(s.job.date)}` : ''}
                </Text>
              </View>
              <View style={{ alignItems: 'flex-end' }}>
                <Text style={styles.hours}>{s.hours.toFixed(1)}h</Text>
                {s.onClock && <Badge label={t('timesheets.onTheClock')} tone="warning" />}
              </View>
            </View>
          ))}
        </Card>
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  screen: { padding: Spacing.lg, paddingBottom: Spacing.xxxl },
  totalsRow: { flexDirection: 'row' },
  totalNum: { fontSize: FontSizes.xl, fontWeight: '900', color: Colors.accent },
  totalLabel: { fontSize: FontSizes.xs, color: Colors.slate, marginTop: 2 },
  row: { flexDirection: 'row', alignItems: 'center', gap: Spacing.sm, paddingVertical: Spacing.sm, paddingHorizontal: Spacing.xs },
  rowBorder: { borderBottomWidth: 1, borderBottomColor: Colors.line },
  rowTitle: { fontSize: FontSizes.sm, fontWeight: '800', color: Colors.ink },
  meta: { fontSize: FontSizes.xs, color: Colors.slate, marginTop: 1 },
  hours: { fontSize: FontSizes.sm, fontWeight: '900', color: Colors.ink, fontVariant: ['tabular-nums'] },
});

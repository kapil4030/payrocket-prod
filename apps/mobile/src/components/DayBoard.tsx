/**
 * The day/crew board — who's free, who's booked, across the whole crew for
 * one day. Extracted from the Jobs tab's "Board" toggle (docs/15 P0.2) so
 * both that toggle and the new dedicated /schedule screen (docs/18) render
 * the identical grid instead of two copies drifting apart.
 */
import React, { useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { AvailabilityGrid, type GridPerson } from '@/components/AvailabilityGrid';
import { addDaysStr, formatDayLabel, ymd } from '@/components/schedule-shared';
import { useSelect } from '@/lib/data';
import { Colors, FontSizes, Spacing } from '@/lib/theme';
import { Empty } from '@/lib/ui';
import type { BoardRow } from '@/app/(tabs)/jobs';

export function DayBoard({ jobs, onJobPress }: { jobs: BoardRow[]; onJobPress: (jobId: string) => void }) {
  const [boardDate, setBoardDate] = useState(() => ymd(new Date()));
  // Who's-free is across the WHOLE crew for the day, so it includes the
  // owner too -- same solo-shop reasoning as the per-job dispatch grid.
  const boardTechs = useSelect<GridPerson>('app_user', 'select=id,name,role&role=in.(technician,owner)&order=name');

  return (
    <View>
      <View style={styles.dayNavRow}>
        <Pressable onPress={() => setBoardDate((d) => addDaysStr(d, -1))} accessibilityRole="button" accessibilityLabel="Previous day" style={styles.dayNavBtn}>
          <Text style={styles.dayNavText}>‹</Text>
        </Pressable>
        <Text style={styles.dayLabel}>{formatDayLabel(boardDate)}</Text>
        <Pressable onPress={() => setBoardDate((d) => addDaysStr(d, 1))} accessibilityRole="button" accessibilityLabel="Next day" style={styles.dayNavBtn}>
          <Text style={styles.dayNavText}>›</Text>
        </Pressable>
      </View>
      {boardTechs.rows.length === 0 ? (
        <Empty message={boardTechs.loading ? 'Loading the crew…' : 'No one schedulable yet — add a teammate under Team.'} />
      ) : (
        <AvailabilityGrid date={boardDate} people={boardTechs.rows} jobs={jobs} onJobPress={onJobPress} />
      )}
      <Text style={styles.boardHint}>Tap a booked slot to open that job. Assign or reschedule from the job itself.</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  dayNavRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: Spacing.md, marginBottom: Spacing.sm },
  dayNavBtn: { paddingHorizontal: Spacing.md, paddingVertical: Spacing.xs },
  dayNavText: { fontSize: FontSizes.lg, fontWeight: '900', color: Colors.navy },
  dayLabel: { fontSize: FontSizes.sm, fontWeight: '800', color: Colors.ink, minWidth: 120, textAlign: 'center' },
  boardHint: { fontSize: FontSizes.xs, color: Colors.slate, marginTop: Spacing.xs, textAlign: 'center' },
});

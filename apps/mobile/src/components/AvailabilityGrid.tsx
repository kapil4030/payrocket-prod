/**
 * Who's-free grid — ported from the field-os prototype's
 * components/AvailabilityGrid.tsx ("when I select a date, it's not clear
 * what techs and time slots are open — this will make me double or triple
 * book", Kapil). Times run down the left, each assignable person is a
 * column; a cell is either the job already booked there (tap to see what),
 * or an open slot (tap to pick that person + time in one go). Real data
 * only — the same job_with_assignees rows the board reads.
 *
 * Differences from the prototype: production jobs carry start_at/end_at as
 * full ISO timestamps (not "9:00 AM" strings), so the overlap math works in
 * real time instead of slot-label arithmetic; there's no Avatar component
 * in this app yet, so a column header is just a name + job count.
 */
import React from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';

import { Colors, FontSizes, Radius, Spacing } from '@/lib/theme';
import { rangesOverlap, slotEndIso, slotToIso, STANDARD_TIME_SLOTS } from './schedule-shared';

export interface GridJob {
  id: string;
  date: string | null;
  start_at: string | null;
  end_at: string | null;
  title: string;
  customer_name: string;
  assignees: { user_id: string; name: string }[];
}

export interface GridPerson {
  id: string;
  name: string;
}

export interface GridSelection {
  techId: string;
  slot: string;
}

interface Props {
  date: string;
  people: GridPerson[];
  jobs: GridJob[];
  /** The job being scheduled right now — its own existing slot never counts as a conflict against itself. */
  excludeJobId?: string;
  slots?: readonly string[];
  selected?: GridSelection | null;
  /** Omit for a read-mostly view (the day board across everyone) — open cells
   * then just show free, nothing to tap. Job dispatch (one job's own pick)
   * always passes this. */
  onPick?: (techId: string, slot: string) => void;
  /** The day board passes this so tapping a busy cell opens that job; job
   * dispatch leaves it out — the cell you're already looking at isn't a link. */
  onJobPress?: (jobId: string) => void;
}

function jobAt(personId: string, slot: string, date: string, slots: readonly string[], dayJobs: GridJob[]): GridJob | undefined {
  const start = slotToIso(date, slot);
  const end = slotEndIso(date, slots, slot);
  return dayJobs.find((j) => {
    if (!j.start_at || !j.assignees.some((a) => a.user_id === personId)) return false;
    const je = j.end_at ?? new Date(new Date(j.start_at).getTime() + 120 * 60_000).toISOString();
    return rangesOverlap(start, end, j.start_at, je);
  });
}

export function AvailabilityGrid({ date, people, jobs, excludeJobId, slots = STANDARD_TIME_SLOTS, selected, onPick, onJobPress }: Props) {
  const dayJobs = jobs.filter((j) => j.date === date && j.id !== excludeJobId);
  if (people.length === 0) return null;
  return (
    <View style={s.wrap}>
      <ScrollView horizontal showsHorizontalScrollIndicator={false}>
        <View>
          <View style={s.row}>
            <View style={[s.timeCell, s.headCell]} />
            {people.map((p) => {
              const booked = dayJobs.filter((j) => j.assignees.some((a) => a.user_id === p.id)).length;
              return (
                <View key={p.id} style={s.personHead}>
                  <Text style={s.personHeadText} numberOfLines={1}>{p.name.split(' ')[0]}</Text>
                  <Text style={s.personHeadSub}>{booked === 0 ? 'free all day' : `${booked} job${booked === 1 ? '' : 's'}`}</Text>
                </View>
              );
            })}
          </View>
          {slots.map((slot) => (
            <View key={slot} style={s.row}>
              <View style={s.timeCell}>
                <Text style={s.timeText}>{slot}</Text>
              </View>
              {people.map((p) => {
                const job = jobAt(p.id, slot, date, slots, dayJobs);
                const isSelected = selected?.techId === p.id && selected?.slot === slot;
                if (job) {
                  const label = `${p.name.split(' ')[0]} — ${slot} booked: ${job.title}`;
                  if (onJobPress) {
                    return (
                      <Pressable key={p.id} style={[s.cell, s.busyCell]} accessibilityRole="button" accessibilityLabel={label} onPress={() => onJobPress(job.id)}>
                        <Text style={s.busyText} numberOfLines={2}>{job.title}</Text>
                      </Pressable>
                    );
                  }
                  return (
                    <View key={p.id} style={[s.cell, s.busyCell]} accessibilityLabel={label}>
                      <Text style={s.busyText} numberOfLines={2}>{job.title}</Text>
                    </View>
                  );
                }
                if (!onPick) {
                  return (
                    <View key={p.id} style={[s.cell, s.openCell]} accessibilityLabel={`${p.name.split(' ')[0]} — ${slot} open`}>
                      <Text style={s.openText}>·</Text>
                    </View>
                  );
                }
                return (
                  <Pressable
                    key={p.id}
                    style={[s.cell, s.openCell, isSelected && s.selectedCell]}
                    accessibilityRole="button"
                    accessibilityLabel={`${p.name.split(' ')[0]} — ${slot} open`}
                    onPress={() => onPick(p.id, slot)}
                  >
                    <Text style={[s.openText, isSelected && s.selectedText]}>{isSelected ? '✓' : '·'}</Text>
                  </Pressable>
                );
              })}
            </View>
          ))}
        </View>
      </ScrollView>
    </View>
  );
}

const CELL_W = 88;
const s = StyleSheet.create({
  wrap: { borderWidth: 1, borderColor: Colors.line, borderRadius: Radius.md, backgroundColor: Colors.white, overflow: 'hidden', marginBottom: Spacing.sm },
  row: { flexDirection: 'row' },
  timeCell: { width: 62, paddingVertical: 8, paddingHorizontal: Spacing.xs, justifyContent: 'center', borderRightWidth: 1, borderRightColor: Colors.line, borderTopWidth: 1, borderTopColor: Colors.line, backgroundColor: Colors.paper },
  headCell: { borderTopWidth: 0 },
  timeText: { fontSize: 10, fontWeight: '700', color: Colors.slate },
  personHead: { width: CELL_W, alignItems: 'center', paddingVertical: 6, gap: 1, borderRightWidth: 1, borderRightColor: Colors.line, backgroundColor: Colors.paper },
  personHeadText: { fontSize: FontSizes.xs, fontWeight: '700', color: Colors.ink },
  personHeadSub: { fontSize: 9, color: Colors.slate },
  cell: { width: CELL_W, minHeight: 36, borderTopWidth: 1, borderTopColor: Colors.line, borderRightWidth: 1, borderRightColor: Colors.line, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 3 },
  busyCell: { backgroundColor: Colors.line },
  busyText: { fontSize: 9, fontWeight: '700', color: Colors.slate, textAlign: 'center' },
  openCell: { backgroundColor: Colors.white },
  openText: { fontSize: FontSizes.sm, color: Colors.gray },
  selectedCell: { backgroundColor: Colors.navy },
  selectedText: { color: Colors.white, fontWeight: '800' },
});

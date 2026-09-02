/** The activity trail — every human and agent action, verbatim from
 * activity_log (rule 4: nothing acts unlogged). Read-only by design. */
import React from 'react';
import { RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native';

import { useSelect } from '@/lib/data';
import { Colors, FontSizes, Spacing } from '@/lib/theme';
import { Badge, Card, Empty, ErrorNote, Loading } from '@/lib/ui';

interface ActivityRow {
  id: string;
  actor_role: string;
  action: string;
  description: string;
  created_at: string;
}

export default function ActivityScreen() {
  const log = useSelect<ActivityRow>('activity_log', 'select=id,actor_role,action,description,created_at&order=created_at.desc&limit=100');

  return (
    <ScrollView
      contentContainerStyle={styles.screen}
      refreshControl={<RefreshControl refreshing={log.loading} onRefresh={log.refresh} tintColor={Colors.navy} />}
    >
      {log.error ? <ErrorNote message={log.error} onRetry={log.refresh} /> : null}
      {log.loading && log.rows.length === 0 ? (
        <Loading label="Loading the trail…" />
      ) : log.rows.length === 0 ? (
        <Empty message="Nothing yet — every action lands here as it happens." />
      ) : (
        <Card style={{ paddingVertical: Spacing.xs }}>
          {log.rows.map((r, i) => (
            <View key={r.id} style={[styles.row, i < log.rows.length - 1 && styles.rowBorder]}>
              <View style={{ flex: 1 }}>
                <Text style={styles.desc}>{r.description}</Text>
                <Text style={styles.meta}>{new Date(r.created_at).toLocaleString()} · {r.action.replace(/_/g, ' ')}</Text>
              </View>
              <Badge label={r.actor_role} tone={r.actor_role === 'system' ? 'info' : 'success'} />
            </View>
          ))}
        </Card>
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  screen: { padding: Spacing.lg, paddingBottom: Spacing.xxxl },
  row: { flexDirection: 'row', alignItems: 'flex-start', gap: Spacing.sm, paddingVertical: Spacing.sm, paddingHorizontal: Spacing.xs },
  rowBorder: { borderBottomWidth: 1, borderBottomColor: Colors.line },
  desc: { fontSize: FontSizes.sm, color: Colors.ink, lineHeight: 19 },
  meta: { fontSize: FontSizes.xs, color: Colors.slate, marginTop: 2 },
});

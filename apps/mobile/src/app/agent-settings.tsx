/**
 * Trust settings — its own route (split from the Agent inbox, mirroring the
 * prototype's Sep 17 split of the dial into /agent/settings), so the inbox
 * stays about what needs a decision today, not about configuring the agent.
 * The dial only ever tightens (invariant 11 — enforced by the trigger on
 * `tenant`); this UI locks a chip that would loosen it rather than letting
 * the request round-trip to a 4xx.
 */
import React from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';

import { useCommand, useSelect } from '@/lib/data';
import { notify } from '@/lib/notice';
import { Colors, FontSizes, Spacing } from '@/lib/theme';
import { Card, Empty, ErrorNote, SectionLabel } from '@/lib/ui';
import { agentStyles, DIAL_KINDS, LEVELS, RANK } from '@/components/agent-shared';
import { useSession } from '@/lib/session-context';

interface TenantTrustRow { trust_overrides: Record<string, 'auto' | 'draft' | 'human'> }

export default function AgentSettingsScreen() {
  const session = useSession();
  const me = session.actor;
  const cmd = useCommand();
  const dial = useSelect<TenantTrustRow>('tenant', 'select=trust_overrides');
  const overrides = dial.rows[0]?.trust_overrides ?? {};

  if (me?.role !== 'owner') {
    return (
      <ScrollView contentContainerStyle={styles.screen}>
        <Empty message="Trust settings are owner-only." />
      </ScrollView>
    );
  }

  async function tighten(kind: string, level: 'auto' | 'draft' | 'human') {
    const label = DIAL_KINDS.find((d) => d.kind === kind)?.label ?? kind;
    const ok = await cmd.run('settings.trust', { overrides: { [kind]: level } });
    if (ok) notify(`${label}: now ${level === 'human' ? 'always asks you first' : level === 'draft' ? 'drafts for your approval' : 'automatic'} — and it can only get stricter.`);
  }

  return (
    <ScrollView contentContainerStyle={styles.screen}>
      {cmd.error ? <ErrorNote message={cmd.error} onRetry={cmd.clearError} /> : null}
      {dial.error ? <ErrorNote message={dial.error} onRetry={dial.refresh} /> : null}

      <SectionLabel>Assistant trust</SectionLabel>
      <Card>
        <Text style={agentStyles.meta}>
          How much the assistant may do on its own, per action. The dial only tightens — it can never be loosened, and the database itself enforces that.
        </Text>
        {DIAL_KINDS.map(({ kind, label }) => {
          const current = overrides[kind];
          return (
            <View key={kind} style={agentStyles.dialRow}>
              <Text style={agentStyles.dialLabel}>{label}</Text>
              <View style={agentStyles.dialChips}>
                {LEVELS.map((lvl) => {
                  const active = current === lvl;
                  const looser = current !== undefined && RANK[lvl] < RANK[current];
                  return (
                    <Pressable
                      key={lvl}
                      style={[agentStyles.chip, active && agentStyles.chipActive, looser && agentStyles.chipLocked]}
                      disabled={cmd.busy || active || looser}
                      onPress={() => void tighten(kind, lvl)}
                      accessibilityRole="button"
                      accessibilityLabel={`${label}: set to ${lvl}`}
                    >
                      <Text style={[agentStyles.chipText, active && agentStyles.chipTextActive, looser && agentStyles.chipTextLocked]}>
                        {lvl}{looser ? ' 🔒' : ''}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
              {current === undefined && <Text style={agentStyles.dialDefault}>policy default</Text>}
            </View>
          );
        })}
      </Card>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  screen: { padding: Spacing.lg, paddingBottom: Spacing.xxxl },
});

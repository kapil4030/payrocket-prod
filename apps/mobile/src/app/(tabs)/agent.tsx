/**
 * Agent inbox — its own first-class screen (Sep 22), ported from the
 * prototype's /agent screen rather than buried in More: this is the
 * product's differentiator, so it gets its own tab. One verb per tab, same
 * as the prototype — Needs approval only approves/dismisses, Handled is
 * read-only. The trust dial lives on its own route (agent-settings), a tap
 * away via the gear, exactly like the prototype split its dial out of the
 * inbox on Sep 17.
 */
import Ionicons from '@expo/vector-icons/Ionicons';
import { useRouter } from 'expo-router';
import React, { useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';

import { useCommand, useSelect } from '@/lib/data';
import { notify } from '@/lib/notice';
import { useSession } from '@/lib/session-context';
import { Colors, FontSizes, Spacing } from '@/lib/theme';
import { Badge, Button, Card, Empty, ErrorNote, SectionLabel } from '@/lib/ui';
import { agentStyles, describeAction, TRUST_TONE, type ProposalListRow } from '@/components/agent-shared';

type InboxTab = 'needs-approval' | 'handled';

export default function AgentInboxScreen() {
  const session = useSession();
  const router = useRouter();
  const cmd = useCommand();
  const me = session.actor;
  const isStaff = me?.role === 'owner' || me?.role === 'dispatcher';
  const [tab, setTab] = useState<InboxTab>('needs-approval');

  // Pending proposals are only ever draft/human trust by construction — an
  // auto-trust proposal executes immediately and never sits at 'pending'
  // (see executeAction / recordProposalFailure), so this is already exactly
  // "needs-approval: pending, human+draft trust" without an extra filter.
  const pending = useSelect<ProposalListRow>('proposal', 'select=id,trust,status,rationale,action,created_at&status=eq.pending&order=created_at.desc&limit=50');
  const decided = useSelect<ProposalListRow>('proposal', 'select=id,trust,status,rationale,action,created_at&status=neq.pending&order=created_at.desc&limit=30');

  if (!isStaff) {
    return (
      <ScrollView contentContainerStyle={styles.screen}>
        <Empty message="The agent inbox is for owners and dispatchers." />
      </ScrollView>
    );
  }

  return (
    <ScrollView contentContainerStyle={styles.screen}>
      <View style={styles.header}>
        <Text style={styles.headerTitle}>Agent</Text>
        <Pressable
          onPress={() => router.push('/agent-settings')}
          accessibilityRole="button"
          accessibilityLabel="Trust settings"
          style={styles.gearBtn}
        >
          <Ionicons name="settings-outline" size={20} color={Colors.slate} />
        </Pressable>
      </View>

      {cmd.error ? <ErrorNote message={cmd.error} onRetry={cmd.clearError} /> : null}

      <View style={agentStyles.tabBar}>
        <Pressable style={[agentStyles.tabBtn, tab === 'needs-approval' && agentStyles.tabBtnActive]} onPress={() => setTab('needs-approval')}>
          <Text style={[agentStyles.tabBtnText, tab === 'needs-approval' && agentStyles.tabBtnTextActive]}>
            Needs approval{pending.rows.length > 0 ? ` (${pending.rows.length})` : ''}
          </Text>
        </Pressable>
        <Pressable style={[agentStyles.tabBtn, tab === 'handled' && agentStyles.tabBtnActive]} onPress={() => setTab('handled')}>
          <Text style={[agentStyles.tabBtnText, tab === 'handled' && agentStyles.tabBtnTextActive]}>Handled</Text>
        </Pressable>
      </View>

      {tab === 'needs-approval' && (
        <>
          {pending.error ? <ErrorNote message={pending.error} onRetry={pending.refresh} /> : null}
          {pending.rows.length === 0 ? (
            <Empty message="Nothing waiting on you. The assistant acts on routine things automatically and asks here when a call is yours to make." />
          ) : (
            pending.rows.map((p) => (
              <Card key={p.id}>
                <View style={agentStyles.propHead}>
                  <Text style={agentStyles.propTitle}>{describeAction(p.action)}</Text>
                  <Badge label={p.trust} tone={TRUST_TONE[p.trust]} />
                </View>
                <Text style={agentStyles.rationale}>{p.rationale}</Text>
                <Button
                  label={cmd.busy ? 'Working…' : 'Approve'}
                  onPress={() => void cmd.run('proposal.approve', { proposalId: p.id }).then((ok) => ok && notify('Done — the action ran and is on the activity trail.'))}
                  disabled={cmd.busy}
                />
                <Button
                  label="Dismiss"
                  variant="ghost"
                  onPress={() => void cmd.run('proposal.dismiss', { proposalId: p.id }).then((ok) => ok && notify('Dismissed — nothing was done, and your no is on record.'))}
                  disabled={cmd.busy}
                />
              </Card>
            ))
          )}
        </>
      )}

      {tab === 'handled' && (
        <>
          {decided.error ? <ErrorNote message={decided.error} onRetry={decided.refresh} /> : null}
          {decided.rows.length === 0 ? (
            <Empty message="Nothing handled yet — approved, dismissed, and auto-run actions will show up here." />
          ) : (
            <Card style={{ paddingVertical: Spacing.xs }}>
              {decided.rows.map((p, i) => (
                <View key={p.id} style={[agentStyles.trailRow, i < decided.rows.length - 1 && agentStyles.rowBorder]}>
                  <View style={{ flex: 1 }}>
                    <Text style={agentStyles.trailTitle}>{describeAction(p.action)}</Text>
                    <Text style={agentStyles.meta}>{new Date(p.created_at).toLocaleString()}</Text>
                  </View>
                  <Badge
                    label={p.status === 'executed' ? 'auto' : p.status}
                    tone={p.status === 'dismissed' || p.status === 'failed' ? 'danger' : 'success'}
                  />
                </View>
              ))}
            </Card>
          )}
        </>
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  screen: { padding: Spacing.lg, paddingBottom: Spacing.xxxl },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: Spacing.md },
  headerTitle: { fontSize: FontSizes.xxl, fontWeight: '900', color: Colors.ink },
  gearBtn: { padding: Spacing.xs },
});

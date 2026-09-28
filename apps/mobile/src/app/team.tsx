/**
 * Team — the people and the crews, live. Add a teammate (their login links
 * later; they're schedulable immediately) and build crews: pick members,
 * pick the lead — crew.create is atomic server-side.
 */
import React, { useState } from 'react';
import { Linking, Platform, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';

import { useCommand, useSelect } from '@/lib/data';
import { notify } from '@/lib/notice';
import { useSession, useSessionStore } from '@/lib/session-context';
import { Colors, FontSizes, Radius, Spacing } from '@/lib/theme';
import { Badge, Button, Card, Empty, ErrorNote, Loading, SectionLabel } from '@/lib/ui';

interface StaffListRow { id: string; name: string; role: 'owner' | 'dispatcher' | 'technician'; phone: string; auth_user_id: string | null; hourly_rate_cents: string | number }
interface CrewListRow { id: string; name: string; color: string; lead_user_id: string; active: boolean }

export default function TeamScreen() {
  const staff = useSelect<StaffListRow>('app_user', 'select=id,name,role,phone,auth_user_id,hourly_rate_cents&order=role,name');
  const store = useSessionStore();
  const [invite, setInvite] = useState<{ name: string; code: string; phone: string } | null>(null);
  const [inviteErr, setInviteErr] = useState<string | null>(null);
  // Hourly cost (owner-only): the job-costing input. Tap the rate to edit.
  const [rateFor, setRateFor] = useState<string | null>(null);
  const [rateDraft, setRateDraft] = useState('');

  async function mintInvite(userId: string, name: string, phone = '') {
    setInviteErr(null);
    try {
      const out = await store.client().invite(userId);
      setInvite({ name, code: out.code, phone });
    } catch (e) {
      setInviteErr(e instanceof Error ? e.message : 'Could not create the invite');
    }
  }
  const crews = useSelect<CrewListRow>('crew', 'select=id,name,color,lead_user_id,active&active=eq.true&order=name');
  const cmd = useCommand();
  const session = useSession();
  const canManage = session.actor?.role === 'owner' || session.actor?.role === 'dispatcher';

  const [adding, setAdding] = useState(false);
  const [person, setPerson] = useState({ name: '', phone: '', role: 'technician' as 'technician' | 'dispatcher' });
  const [building, setBuilding] = useState(false);
  const [crewName, setCrewName] = useState('');
  const [memberIds, setMemberIds] = useState<string[]>([]);
  const [leadId, setLeadId] = useState('');

  const techs = staff.rows.filter((s) => s.role === 'technician');

  async function addPerson() {
    const ok = await cmd.run('user.create', { role: person.role, name: person.name.trim(), phone: person.phone.trim() });
    if (ok) {
      setPerson({ name: '', phone: '', role: 'technician' });
      setAdding(false);
      notify(`${ok.name} is on the team and schedulable now — tap Invite on their row when they're ready to sign in.`);
    }
  }

  function toggleMember(id: string) {
    setMemberIds((cur) => (cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id]));
    if (leadId === id) setLeadId('');
  }

  async function createCrew() {
    const lead = leadId || memberIds[0];
    if (!crewName.trim() || memberIds.length === 0 || !lead) return;
    const ok = await cmd.run('crew.create', { name: crewName.trim(), memberIds, leadId: lead });
    if (ok) {
      setCrewName('');
      setMemberIds([]);
      setLeadId('');
      setBuilding(false);
      notify(`${ok.name} created — the scheduler will keep this crew together.`);
    }
  }

  return (
    <ScrollView contentContainerStyle={styles.screen}>
      {cmd.error ? <ErrorNote message={cmd.error} onRetry={cmd.clearError} /> : null}
      {staff.error ? <ErrorNote message={staff.error} onRetry={staff.refresh} /> : null}

      <SectionLabel>{`People · ${staff.rows.length}`}</SectionLabel>
      {inviteErr ? <ErrorNote message={inviteErr} onRetry={() => setInviteErr(null)} /> : null}
      {staff.loading && staff.rows.length === 0 ? (
        <Loading label="Loading your team…" />
      ) : (
      <Card style={{ paddingVertical: Spacing.xs }}>
        {staff.rows.map((p, i) => (
          <View key={p.id} style={[styles.row, i < staff.rows.length - 1 && styles.rowBorder]}>
            <View style={{ flex: 1 }}>
              <Text style={styles.name}>{p.name}</Text>
              <Text style={styles.meta}>{fmtPhone(p.phone)}{p.auth_user_id ? '' : ' · no login yet'}</Text>
              {session.actor?.role === 'owner' && p.role === 'technician' && rateFor !== p.id && (
                <Text style={styles.rateLink} accessibilityRole="link" onPress={() => { setRateFor(p.id); setRateDraft(Number(p.hourly_rate_cents) > 0 ? (Number(p.hourly_rate_cents) / 100).toFixed(2) : ''); }}>
                  {Number(p.hourly_rate_cents) > 0 ? `Costs $${(Number(p.hourly_rate_cents) / 100).toFixed(2)}/h · change` : 'Set hourly cost (for job profit)'}
                </Text>
              )}
              {rateFor === p.id && (
                <View style={styles.rateRow}>
                  <TextInput style={styles.rateInput} value={rateDraft} onChangeText={setRateDraft} keyboardType="decimal-pad" placeholder="52.00" placeholderTextColor={Colors.gray} accessibilityLabel={`${p.name} hourly cost`} />
                  <Button label={cmd.busy ? '…' : 'Save'} variant="secondary" disabled={cmd.busy} onPress={() => {
                    const cents = Math.round(Number(rateDraft.replace(/[^0-9.]/g, '')) * 100);
                    if (!Number.isFinite(cents) || cents < 0) return;
                    void cmd.run('user.setRate', { userId: p.id, hourlyRateCents: cents }).then((ok) => {
                      if (ok) { setRateFor(null); notify(`${p.name} now costs $${(cents / 100).toFixed(2)}/h — job profit uses it from here on.`); staff.refresh(); }
                    });
                  }} />
                  <Button label="Cancel" variant="ghost" onPress={() => setRateFor(null)} />
                </View>
              )}
            </View>
            {!p.auth_user_id && canManage && (
              <Button label="Invite" variant="ghost" onPress={() => void mintInvite(p.id, p.name, p.phone)} />
            )}
            <Badge label={p.role} tone={p.role === 'owner' ? 'success' : p.role === 'dispatcher' ? 'info' : 'warning'} />
          </View>
        ))}
      </Card>
      )}
      {invite && (
        <Card>
          <Text style={styles.name}>Invite code for {invite.name}</Text>
          <Text style={styles.hint}>
            Send them this link — it opens Payrocket with the code already filled in; they just pick an email and password. Valid 7 days.
          </Text>
          <Text selectable style={styles.code} numberOfLines={2}>{inviteLink(invite.code)}</Text>
          {invite.phone ? (
            <Button label={`Text the link to ${invite.name.split(' ')[0]}`} variant="secondary" onPress={() => {
              const body = `You're invited to join the team on Payrocket: ${inviteLink(invite.code)}`;
              void Linking.openURL(`sms:${invite.phone.replace(/[^0-9+]/g, '')}${Platform.OS === 'ios' ? '&' : '?'}body=${encodeURIComponent(body)}`);
            }} />
          ) : null}
          {Platform.OS === 'web' && typeof navigator !== 'undefined' && navigator.clipboard ? (
            <Button label="Copy the link" variant="ghost" onPress={() => { void navigator.clipboard.writeText(inviteLink(invite.code)).then(() => notify('Invite link copied.')); }} />
          ) : null}
          <Button label="Done" variant="ghost" onPress={() => setInvite(null)} />
        </Card>
      )}
      {canManage && (
        <Button label={adding ? 'Cancel' : '+ Add a teammate'} variant={adding ? 'ghost' : 'secondary'} onPress={() => setAdding((v) => !v)} />
      )}
      {adding && (
        <Card>
          <TextInput style={styles.input} placeholder="Name" placeholderTextColor={Colors.gray} value={person.name} onChangeText={(t) => setPerson((p) => ({ ...p, name: t }))} accessibilityLabel="Teammate name" />
          <TextInput style={styles.input} placeholder="Phone" placeholderTextColor={Colors.gray} keyboardType="phone-pad" value={person.phone} onChangeText={(t) => setPerson((p) => ({ ...p, phone: t }))} accessibilityLabel="Teammate phone" />
          <View style={styles.roleRow}>
            {(['technician', 'dispatcher'] as const).map((r) => (
              <View key={r} style={{ flex: 1 }}>
                <Button label={`${r}${person.role === r ? ' ✓' : ''}`} variant={person.role === r ? 'secondary' : 'ghost'} onPress={() => setPerson((p) => ({ ...p, role: r }))} />
              </View>
            ))}
          </View>
          <Text style={styles.hint}>They can be scheduled right away — tap Invite on their row once they're ready to sign in.</Text>
          <Button label={cmd.busy ? 'Adding…' : 'Add to the team'} onPress={addPerson} disabled={cmd.busy || !person.name.trim() || !person.phone.trim()} />
        </Card>
      )}

      <SectionLabel>{`Crews · ${crews.rows.length}`}</SectionLabel>
      {crews.loading && crews.rows.length === 0 ? (
        <Loading label="Loading crews…" />
      ) : crews.rows.length === 0 ? (
        <Empty message="No crews yet — most companies start with one truck, one crew." />
      ) : (
        <Card style={{ paddingVertical: Spacing.xs }}>
          {crews.rows.map((c, i) => {
            const lead = staff.rows.find((s) => s.id === c.lead_user_id);
            return (
              <View key={c.id} style={[styles.row, i < crews.rows.length - 1 && styles.rowBorder]}>
                <View style={[styles.crewDot, { backgroundColor: c.color || Colors.line }]} />
                <View style={{ flex: 1 }}>
                  <Text style={styles.name}>{c.name}</Text>
                  <Text style={styles.meta}>{lead ? `Lead: ${lead.name}` : ''}</Text>
                </View>
              </View>
            );
          })}
        </Card>
      )}
      {canManage && techs.length > 0 && (
        <Button label={building ? 'Cancel' : '+ New crew'} variant={building ? 'ghost' : 'secondary'} onPress={() => setBuilding((v) => !v)} />
      )}
      {building && (
        <Card>
          <TextInput style={styles.input} placeholder="Crew name (e.g. Crew A)" placeholderTextColor={Colors.gray} value={crewName} onChangeText={setCrewName} accessibilityLabel="Crew name" />
          <Text style={styles.hint}>Tap to add members; tap ★ to pick the lead.</Text>
          {techs.map((t) => {
            const inCrew = memberIds.includes(t.id);
            return (
              <View key={t.id} style={styles.pickRow}>
                <View style={{ flex: 1 }}>
                  <Button label={`${t.name}${inCrew ? ' ✓' : ''}`} variant={inCrew ? 'secondary' : 'ghost'} onPress={() => toggleMember(t.id)} />
                </View>
                {inCrew && (
                  <Button label={leadId === t.id ? '★ lead' : '☆'} variant={leadId === t.id ? 'primary' : 'ghost'} onPress={() => setLeadId(t.id)} />
                )}
              </View>
            );
          })}
          <Button
            label={cmd.busy ? 'Creating…' : 'Create crew'}
            onPress={createCrew}
            disabled={cmd.busy || !crewName.trim() || memberIds.length === 0}
          />
        </Card>
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  rateLink: { fontSize: FontSizes.xs, color: Colors.navy, fontWeight: '700', marginTop: 3 },
  rateRow: { flexDirection: 'row', alignItems: 'center', gap: Spacing.xs, marginTop: 6 },
  rateInput: { borderWidth: 1, borderColor: Colors.line, borderRadius: Radius.md, backgroundColor: Colors.white, paddingHorizontal: Spacing.sm, paddingVertical: 6, fontSize: FontSizes.sm, color: Colors.ink, width: 90 },
  screen: { padding: Spacing.lg, paddingBottom: Spacing.xxxl },
  row: { flexDirection: 'row', alignItems: 'center', gap: Spacing.sm, paddingVertical: Spacing.sm, paddingHorizontal: Spacing.xs },
  rowBorder: { borderBottomWidth: 1, borderBottomColor: Colors.line },
  crewDot: { width: 10, height: 28, borderRadius: Radius.pill },
  name: { fontSize: FontSizes.sm, fontWeight: '800', color: Colors.ink },
  meta: { fontSize: FontSizes.xs, color: Colors.slate, marginTop: 1 },
  hint: { fontSize: FontSizes.xs, color: Colors.slate, marginBottom: Spacing.sm },
  input: {
    borderWidth: 1, borderColor: Colors.line, borderRadius: Radius.md, paddingHorizontal: Spacing.md,
    paddingVertical: 9, fontSize: FontSizes.sm, color: Colors.ink, backgroundColor: Colors.paper, marginBottom: Spacing.sm,
  },
  roleRow: { flexDirection: 'row', gap: Spacing.xs, marginBottom: Spacing.sm },
  code: {
    fontSize: FontSizes.xs, color: Colors.ink, backgroundColor: Colors.paper, borderWidth: 1,
    borderColor: Colors.line, borderRadius: Radius.md, padding: Spacing.sm, marginBottom: Spacing.sm,
  },
  pickRow: { flexDirection: 'row', alignItems: 'center', gap: Spacing.xs },
});

/** The join link a new teammate opens — sign-in reads ?mode=join&code= and pre-fills the code. */
function inviteLink(code: string): string {
  const origin = Platform.OS === 'web' && typeof window !== 'undefined' ? window.location.origin : 'https://app.payrocket.ai';
  return `${origin}/sign-in?mode=join&code=${encodeURIComponent(code)}`;
}

/** "5125550133" / "+15125550133" → "(512) 555-0133"; anything else as typed. */
function fmtPhone(raw: string): string {
  const d = raw.replace(/\D/g, '').replace(/^1(?=\d{10}$)/, '');
  return d.length === 10 ? `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}` : raw;
}

/**
 * Job detail — where the work actually moves. Advance walks the real status
 * machine (the SERVER enforces lead-only close; its refusal shows verbatim),
 * assignees clock in/out on their own visit, dispatch assigns a tech and
 * reschedules. Every action is a command; every reader refetches after.
 */
import { useLocalSearchParams, useRouter } from 'expo-router';
import React, { useEffect, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';

import type { ChecklistItem } from '@field-os/client';

import type { JobCostingResult } from '@field-os/client';

import { useCommand, useSelect } from '@/lib/data';
import { notify } from '@/lib/notice';
import { fmtCents } from '@/lib/money';
import { useSession, useSessionStore } from '@/lib/session-context';
import { Colors, FontSizes, Radius, Spacing } from '@/lib/theme';
import { Badge, Button, Card, Empty, ErrorNote, Loading, SectionLabel } from '@/lib/ui';
import { STATUS_LABEL, STATUS_TONE } from './../(tabs)/jobs';
import type { BoardRow } from './../(tabs)/jobs';

const NEXT_ACTION: Partial<Record<BoardRow['status'], string>> = {
  scheduled: 'Head out (en route)',
  en_route: 'Arrived — start work',
  in_progress: 'Close the job',
};

interface TechRow { id: string; name: string; role: string }
interface JobDetailsRow { id: string; notes: string; checklist: ChecklistItem[]; line_items: { description: string; qty: number; unit_cents: number; approval?: 'pending' | 'approved' | 'declined' }[] }

export default function JobDetailScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const jobs = useSelect<BoardRow>('job_with_assignees', `id=eq.${id}`);
  const details = useSelect<JobDetailsRow>('job', `id=eq.${id}&select=id,notes,checklist,line_items`);
  const techs = useSelect<TechRow>('app_user', 'select=id,name,role&role=eq.technician&order=name');
  const cmd = useCommand();
  const router = useRouter();
  const session = useSession();
  const me = session.actor;
  const [newDate, setNewDate] = useState('');
  const [newItem, setNewItem] = useState('');
  const [editingNotes, setEditingNotes] = useState(false);
  const [notesDraft, setNotesDraft] = useState('');
  // Mid-job change order: added work that needs the customer's OK first.
  const [changeDesc, setChangeDesc] = useState('');
  const [changeAmt, setChangeAmt] = useState('');
  const [changeMsg, setChangeMsg] = useState('');
  // Non-part spend logged against the job (permits, dump fees, supply runs).
  const [expDesc, setExpDesc] = useState('');
  const [expAmt, setExpAmt] = useState('');
  const store = useSessionStore();
  // Job costing (owner/dispatcher): price − clocked labor − expenses,
  // computed in the ledger package server-side. Refreshes with the job.
  const [costing, setCosting] = useState<JobCostingResult | null>(null);
  const canSeeCosting = me?.role === 'owner' || me?.role === 'dispatcher';
  useEffect(() => {
    if (!canSeeCosting || typeof id !== 'string') return;
    let on = true;
    store.client().command('job.costing', { jobId: id }).then((c) => { if (on) setCosting(c); }).catch(() => {});
    return () => { on = false; };
  }, [store, id, canSeeCosting, jobs.rows.length]);

  const job = jobs.rows[0];
  const det = details.rows[0];
  if (jobs.loading && !job) return <Loading label="Loading job…" />;
  if (!job) return <Empty message={jobs.error ?? 'Job not found (or not in your company).'} />;

  const myAssignment = job.assignees.find((a) => a.user_id === me?.actorId);
  const canDispatch = me?.role === 'owner' || me?.role === 'dispatcher';
  const canWork = canDispatch || Boolean(myAssignment);
  const seesPrices = canDispatch;
  const nextLabel = NEXT_ACTION[job.status];

  async function toggleItem(index: number) {
    if (!det) return;
    const checklist = det.checklist.map((c, i) => (i === index ? { ...c, done: !c.done } : c));
    await cmd.run('job.updateDetails', { jobId: job.id, patch: { checklist } });
  }

  async function addItem() {
    if (!det || !newItem.trim()) return;
    const checklist = [...det.checklist, { text: newItem.trim(), done: false }];
    const ok = await cmd.run('job.updateDetails', { jobId: job.id, patch: { checklist } });
    if (ok) setNewItem('');
  }

  async function saveNotes() {
    const ok = await cmd.run('job.updateDetails', { jobId: job.id, patch: { notes: notesDraft } });
    if (ok) setEditingNotes(false);
  }

  async function proposeAddedWork() {
    const cents = Math.round(Number(changeAmt.replace(/[^0-9.]/g, '')) * 100);
    if (!changeDesc.trim() || !Number.isFinite(cents) || cents <= 0) return;
    const ok = await cmd.run('job.proposeChange', { jobId: job.id, description: changeDesc.trim(), qty: 1, unitCents: cents });
    if (!ok) return;
    // Mint the customer's OK link; the agent texts it (auto, dial-governed).
    try {
      await store.client().shareLink('job_change', job.id);
      setChangeMsg("Sent — they'll get a text with an Approve button. It only bills if they OK it.");
    } catch {
      setChangeMsg('Added as pending — could not mint the link; try again from a better connection.');
    }
    setChangeDesc(''); setChangeAmt('');
    details.refresh();
  }

  async function logJobExpense() {
    const cents = Math.round(Number(expAmt.replace(/[^0-9.]/g, '')) * 100);
    if (!expDesc.trim() || !Number.isFinite(cents) || cents <= 0) return;
    const ok = await cmd.run('expense.log', { jobId: job.id, amountCents: cents, description: expDesc.trim() });
    if (!ok) return;
    setExpDesc(''); setExpAmt('');
    store.client().command('job.costing', { jobId: job.id }).then(setCosting).catch(() => {});
  }

  return (
    <ScrollView contentContainerStyle={styles.screen}>
      {cmd.error ? <ErrorNote message={cmd.error} onRetry={cmd.clearError} /> : null}

      <Card>
        <View style={styles.head}>
          <View style={{ flex: 1 }}>
            <Text style={styles.title}>{job.title}</Text>
            <Text style={styles.meta}>{job.customer_name} · {job.trade}{job.date ? ` · ${job.date}` : ' · unscheduled'}</Text>
          </View>
          <Badge label={STATUS_LABEL[job.status]} tone={STATUS_TONE[job.status]} />
        </View>
        {nextLabel && (
          <Button
            label={cmd.busy ? 'Working…' : nextLabel}
            onPress={() => void cmd.run('job.advance', { jobId: job.id }).then((out) => {
              if (!out) return;
              if (out.status === 'completed') notify('Job closed. The assistant is drafting the invoice — it will wait for approval under More → AI Assistant.');
              else notify(`Status updated: ${STATUS_LABEL[out.status as BoardRow['status']] ?? out.status}.`);
            })}
            disabled={cmd.busy}
          />
        )}
        {job.status === 'unscheduled' && canDispatch && (
          <Text style={styles.hint}>Assign a tech below to put it on the board.</Text>
        )}
        {job.status === 'completed' && (
          <Button
            label={cmd.busy ? 'Working…' : 'Draft the invoice'}
            onPress={() => void cmd.run('invoice.createFromJob', { jobId: job.id }).then((inv) => {
              if (!inv) return;
              notify('Invoice drafted from the logged work — review and send it.');
              router.push(`/invoice/${inv.id}`);
            })}
            disabled={cmd.busy}
          />
        )}
        <Button label="Open customer" variant="ghost" onPress={() => router.push(`/customer/${job.customer_id}`)} />
      </Card>

      {det && det.line_items.length > 0 && (
        <>
          <SectionLabel>Scope of work</SectionLabel>
          <Card>
            {det.line_items.map((li, i) => (
              <View key={i} style={styles.scopeRow}>
                <Text style={styles.scopeDesc}>
                  {li.description}{li.qty > 1 ? `  ×${li.qty}` : ''}
                  {li.approval === 'pending' ? <Text style={styles.scopePending}>  · awaiting customer OK</Text> : null}
                  {li.approval === 'declined' ? <Text style={styles.scopeDeclined}>  · declined — not billed</Text> : null}
                </Text>
                {seesPrices && <Text style={styles.scopeAmt}>{fmtCents(li.unit_cents)}{li.qty > 1 ? ' ea' : ''}</Text>}
              </View>
            ))}
          </Card>
        </>
      )}

      {canWork && job.status !== 'invoiced' && job.status !== 'paid' && (
        <>
          <SectionLabel>Added work (customer OK first)</SectionLabel>
          <Card>
            {changeMsg ? <Text style={styles.changeMsg}>{changeMsg}</Text> : null}
            <Text style={styles.helper}>Found something mid-job? Describe it and the customer gets a text with an Approve button — it only reaches the invoice if they say yes.</Text>
            <View style={styles.addRow}>
              <TextInput
                style={[styles.input, { flex: 1, marginTop: 0 }]}
                placeholder="e.g. Expansion valve replacement"
                placeholderTextColor={Colors.gray}
                value={changeDesc}
                onChangeText={setChangeDesc}
                accessibilityLabel="Added work description"
              />
              <TextInput
                style={[styles.input, styles.amtInput]}
                placeholder="$"
                placeholderTextColor={Colors.gray}
                value={changeAmt}
                onChangeText={setChangeAmt}
                keyboardType="decimal-pad"
                accessibilityLabel="Added work price"
              />
            </View>
            <Button label={cmd.busy ? 'Working…' : 'Ask the customer to OK it'} variant="secondary" onPress={() => void proposeAddedWork()} disabled={cmd.busy || !changeDesc.trim() || !changeAmt.trim()} />
          </Card>

          <SectionLabel>Expenses on this job</SectionLabel>
          <Card>
            <Text style={styles.helper}>Permits, dump fees, supply runs — logged straight to the books so "what this job made" stays honest.</Text>
            <View style={styles.addRow}>
              <TextInput
                style={[styles.input, { flex: 1, marginTop: 0 }]}
                placeholder="e.g. Dump fee"
                placeholderTextColor={Colors.gray}
                value={expDesc}
                onChangeText={setExpDesc}
                accessibilityLabel="Expense description"
              />
              <TextInput
                style={[styles.input, styles.amtInput]}
                placeholder="$"
                placeholderTextColor={Colors.gray}
                value={expAmt}
                onChangeText={setExpAmt}
                keyboardType="decimal-pad"
                accessibilityLabel="Expense amount"
              />
            </View>
            <Button label={cmd.busy ? 'Working…' : 'Log expense'} variant="secondary" onPress={() => void logJobExpense()} disabled={cmd.busy || !expDesc.trim() || !expAmt.trim()} />
          </Card>
        </>
      )}

      {canSeeCosting && costing && costing.priceCents > 0 && (
        <>
          <SectionLabel>What this job made</SectionLabel>
          <Card>
            <View style={styles.costRow}>
              <Text style={styles.costLabel}>Price</Text>
              <Text style={styles.costAmt}>{fmtCents(costing.priceCents)}</Text>
            </View>
            <View style={styles.costRow}>
              <Text style={styles.costLabel}>Labor ({Math.round(costing.laborMinutes / 6) / 10} h clocked)</Text>
              <Text style={styles.costAmt}>−{fmtCents(costing.laborCostCents)}</Text>
            </View>
            <View style={styles.costRow}>
              <Text style={styles.costLabel}>Expenses</Text>
              <Text style={styles.costAmt}>−{fmtCents(costing.expenseCents)}</Text>
            </View>
            <View style={[styles.costRow, styles.costTotal]}>
              <Text style={[styles.costLabel, { fontWeight: '800', color: Colors.ink }]}>Profit{costing.marginPct !== null ? ` · ${costing.marginPct}%` : ''}</Text>
              <Text style={[styles.costAmt, { fontWeight: '800', color: costing.profitCents >= 0 ? Colors.success : Colors.danger }]}>{fmtCents(costing.profitCents)}</Text>
            </View>
            {costing.unratedTechs.length > 0 && (
              <Text style={styles.costWarn}>Soft number: {costing.unratedTechs.join(', ')} clocked time but has no hourly cost set — add it under Team.</Text>
            )}
          </Card>
        </>
      )}

      {det && (
        <>
          <SectionLabel>Checklist</SectionLabel>
          <Card>
            {det.checklist.length === 0 && <Text style={styles.meta}>No checklist yet — add the steps below.</Text>}
            {det.checklist.map((c, i) => (
              <Pressable
                key={i}
                style={styles.checkRow}
                onPress={() => canWork && void toggleItem(i)}
                accessibilityRole="checkbox"
                accessibilityState={{ checked: c.done }}
                accessibilityLabel={c.text}
              >
                <Text style={[styles.checkBox, c.done && styles.checkBoxDone]}>{c.done ? '✓' : ''}</Text>
                <Text style={[styles.checkText, c.done && styles.checkTextDone]}>{c.text}</Text>
              </Pressable>
            ))}
            {canWork && (
              <View style={styles.addRow}>
                <TextInput
                  style={[styles.input, { flex: 1, marginTop: 0 }]}
                  placeholder="Add a step…"
                  placeholderTextColor={Colors.gray}
                  value={newItem}
                  onChangeText={setNewItem}
                  onSubmitEditing={addItem}
                  accessibilityLabel="New checklist step"
                />
                <Button label="Add" variant="secondary" onPress={addItem} disabled={cmd.busy || !newItem.trim()} />
              </View>
            )}
          </Card>

          <SectionLabel>Notes</SectionLabel>
          <Card>
            {!editingNotes ? (
              <>
                <Text style={det.notes ? styles.notesText : styles.meta}>{det.notes || 'Nothing yet — gate codes, parking, what the customer said.'}</Text>
                {canWork && <Button label={det.notes ? 'Edit notes' : 'Add notes'} variant="ghost" onPress={() => { setNotesDraft(det.notes); setEditingNotes(true); }} />}
              </>
            ) : (
              <>
                <TextInput
                  style={[styles.input, { minHeight: 70 }]}
                  multiline
                  value={notesDraft}
                  onChangeText={setNotesDraft}
                  placeholder="Notes for whoever works this job…"
                  placeholderTextColor={Colors.gray}
                  accessibilityLabel="Job notes"
                />
                <Button label={cmd.busy ? 'Saving…' : 'Save notes'} onPress={saveNotes} disabled={cmd.busy} />
                <Button label="Cancel" variant="ghost" onPress={() => setEditingNotes(false)} />
              </>
            )}
          </Card>
        </>
      )}

      <SectionLabel>Crew on this visit</SectionLabel>
      <Card>
        {job.assignees.length === 0 ? (
          <Text style={styles.meta}>No one assigned yet.</Text>
        ) : (
          job.assignees.map((a) => (
            <View key={a.user_id} style={styles.assigneeRow}>
              <Text style={styles.assigneeName}>{a.name}</Text>
              <Badge label={a.role === 'lead' ? 'Lead' : 'Member'} tone={a.role === 'lead' ? 'success' : 'info'} />
              <Text style={styles.meta}>
                {a.clock_out_at ? 'clocked out' : a.clock_in_at ? 'on the clock' : 'not clocked in'}
              </Text>
            </View>
          ))
        )}
        {myAssignment && !myAssignment.clock_out_at && (
          <Button
            label={cmd.busy ? 'Working…' : myAssignment.clock_in_at ? 'Clock out' : 'Clock in'}
            variant="secondary"
            onPress={() => void cmd.run(myAssignment.clock_in_at ? 'job.clockOut' : 'job.clockIn', { jobId: job.id })}
            disabled={cmd.busy}
          />
        )}
      </Card>

      {canDispatch && (
        <>
          <SectionLabel>Dispatch</SectionLabel>
          <Card>
            <Text style={styles.subhead}>Assign a technician</Text>
            {techs.rows.map((t) => (
              <Button
                key={t.id}
                label={t.name}
                variant="ghost"
                onPress={() => void cmd.run('job.assignTechnician', { jobId: job.id, technicianId: t.id, slot: job.date ? { date: job.date } : undefined })
                  .then((ok) => ok && notify(`${t.name} is on this job${job.status === 'unscheduled' ? ' — it’s on the board now' : ''}.`))}
                disabled={cmd.busy}
              />
            ))}
            <Text style={[styles.subhead, { marginTop: Spacing.md }]}>Reschedule</Text>
            <TextInput
              style={styles.input}
              placeholder="YYYY-MM-DD"
              placeholderTextColor={Colors.gray}
              value={newDate}
              onChangeText={setNewDate}
              accessibilityLabel="New date"
            />
            <Button
              label={cmd.busy ? 'Working…' : 'Move to this date'}
              variant="secondary"
              onPress={() => {
                if (!/^\d{4}-\d{2}-\d{2}$/.test(newDate)) return;
                void cmd.run('job.reschedule', { jobId: job.id, slot: { date: newDate } }).then((ok) => {
                  if (ok) { notify(`Moved to ${newDate}.`); setNewDate(''); }
                });
              }}
              disabled={cmd.busy || !/^\d{4}-\d{2}-\d{2}$/.test(newDate)}
            />
          </Card>
        </>
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  scopePending: { color: Colors.warning, fontSize: FontSizes.xs, fontWeight: '700' },
  scopeDeclined: { color: Colors.gray, fontSize: FontSizes.xs, fontWeight: '700' },
  helper: { fontSize: FontSizes.xs, color: Colors.slate, marginBottom: Spacing.sm, lineHeight: 17 },
  changeMsg: { fontSize: FontSizes.xs, color: Colors.success, fontWeight: '700', marginBottom: Spacing.sm },
  amtInput: { width: 84, marginTop: 0 },
  costRow: { flexDirection: 'row', justifyContent: 'space-between', paddingVertical: 5 },
  costLabel: { fontSize: FontSizes.sm, color: Colors.slate },
  costAmt: { fontSize: FontSizes.sm, color: Colors.ink, fontVariant: ['tabular-nums'] },
  costTotal: { borderTopWidth: 1, borderTopColor: Colors.line, marginTop: 4, paddingTop: 9 },
  costWarn: { fontSize: FontSizes.xs, color: '#B35A00', lineHeight: 16, marginTop: Spacing.sm },
  screen: { padding: Spacing.lg, paddingBottom: Spacing.xxxl },
  head: { flexDirection: 'row', alignItems: 'flex-start', gap: Spacing.sm, marginBottom: Spacing.sm },
  title: { fontSize: FontSizes.lg, fontWeight: '900', color: Colors.ink },
  meta: { fontSize: FontSizes.xs, color: Colors.slate, marginTop: 2 },
  hint: { fontSize: FontSizes.xs, color: Colors.slate, marginTop: Spacing.sm },
  subhead: { fontSize: FontSizes.sm, fontWeight: '800', color: Colors.ink },
  assigneeRow: { flexDirection: 'row', alignItems: 'center', gap: Spacing.sm, paddingVertical: Spacing.xs },
  assigneeName: { flex: 1, fontSize: FontSizes.sm, fontWeight: '700', color: Colors.ink },
  input: {
    borderWidth: 1, borderColor: Colors.line, borderRadius: Radius.md, paddingHorizontal: Spacing.md,
    paddingVertical: 9, fontSize: FontSizes.sm, color: Colors.ink, backgroundColor: Colors.paper, marginTop: Spacing.xs,
  },
  scopeRow: { flexDirection: 'row', justifyContent: 'space-between', paddingVertical: Spacing.xs },
  scopeDesc: { flex: 1, fontSize: FontSizes.sm, color: Colors.ink },
  scopeAmt: { fontSize: FontSizes.sm, color: Colors.slate },
  checkRow: { flexDirection: 'row', alignItems: 'center', gap: Spacing.sm, paddingVertical: Spacing.xs + 2 },
  checkBox: {
    width: 22, height: 22, borderRadius: 6, borderWidth: 2, borderColor: Colors.line, textAlign: 'center',
    fontSize: 14, fontWeight: '900', color: Colors.white, lineHeight: 18,
  },
  checkBoxDone: { backgroundColor: Colors.success, borderColor: Colors.success },
  checkText: { flex: 1, fontSize: FontSizes.sm, color: Colors.ink },
  checkTextDone: { color: Colors.gray, textDecorationLine: 'line-through' },
  addRow: { flexDirection: 'row', gap: Spacing.xs, alignItems: 'center', marginTop: Spacing.xs },
  notesText: { fontSize: FontSizes.sm, color: Colors.ink, lineHeight: 20 },
});

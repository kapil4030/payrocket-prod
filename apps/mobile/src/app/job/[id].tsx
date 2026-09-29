/**
 * Job detail — where the work actually moves. Advance walks the real status
 * machine (the SERVER enforces lead-only close; its refusal shows verbatim),
 * assignees clock in/out on their own visit, dispatch assigns a tech and
 * reschedules. Every action is a command; every reader refetches after.
 *
 * Dispatch (Sep 22, Block 2 of tonight's mobile assignment): the old plain
 * tech-button-list + freeform date field is replaced by the prototype's
 * who's-free AvailabilityGrid — pick a day, tap an open slot for a person,
 * confirm. Same tech at a new time is a reschedule; a different tech is an
 * assignment — either way the grid's own busy cells already keep you from
 * picking an occupied slot, and the confirm step re-checks in real time
 * (exact ISO overlap, not slot-label arithmetic) and warns before it lets a
 * genuine double-book through.
 */
import * as ImagePicker from 'expo-image-picker';
import { useLocalSearchParams, useRouter } from 'expo-router';
import React, { useEffect, useRef, useState } from 'react';
import { Image, Linking, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';

import type { ChecklistItem } from '@field-os/client';

import type { JobCostingResult } from '@field-os/client';

import { fmtDay } from '@/lib/dates';
import { useCommand, useSelect } from '@/lib/data';
import { notify } from '@/lib/notice';
import { fmtCents } from '@/lib/money';
import { useSession, useSessionStore } from '@/lib/session-context';
import { Colors, FontSizes, Radius, Spacing } from '@/lib/theme';
import { Badge, Button, Card, Empty, ErrorNote, Loading, SectionLabel } from '@/lib/ui';
import { t } from '@/lib/i18n';
import { STATUS_LABEL, STATUS_TONE } from './../(tabs)/jobs';
import type { BoardRow } from './../(tabs)/jobs';
import { AvailabilityGrid, type GridJob, type GridSelection } from '@/components/AvailabilityGrid';
import { addDaysStr, formatDayLabel, rangesOverlap, slotEndIso, slotToIso, STANDARD_TIME_SLOTS, ymd } from '@/components/schedule-shared';

const NEXT_ACTION: Partial<Record<BoardRow['status'], string>> = {
  scheduled: t('job.next.headOut'),
  en_route: t('job.next.arrived'),
  in_progress: t('job.next.close'),
};

interface TechRow { id: string; name: string; role: string }
interface JobDetailsRow { id: string; notes: string; checklist: ChecklistItem[]; line_items: { description: string; qty: number; unit_cents: number; approval?: 'pending' | 'approved' | 'declined' }[] }
interface JobPhotoRow { id: string; storage_path: string; caption: string | null; customer_visible: boolean; created_by: string }

export default function JobDetailScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const jobs = useSelect<BoardRow>('job_with_assignees', `id=eq.${id}`);
  const details = useSelect<JobDetailsRow>('job', `id=eq.${id}&select=id,notes,checklist,line_items`);
  // Owner is assignable to jobs now (solo shops) — the grid's columns are
  // whoever job.assignTechnician itself allows.
  // "Getting there" (docs/19 #20): gate codes, pets, parking live on the customer — surface them where the tech works.
  const cust = useSelect<{ id: string; phone: string; address: string; property_notes: string }>(
    'customer', `id=eq.${jobs.rows[0]?.customer_id ?? 'none'}&select=id,phone,address,property_notes`,
  );
  const techs = useSelect<TechRow>('app_user', 'select=id,name,role&role=in.(technician,owner)&order=name');
  const photos = useSelect<JobPhotoRow>('job_photo', `job_id=eq.${id}&select=id,storage_path,caption,customer_visible,created_by&order=created_at.desc`);
  const cmd = useCommand();
  const router = useRouter();
  const session = useSession();
  const me = session.actor;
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
  // Declared with the other hooks — never after an early return (hooks must run in the same order).
  // After-visit summary (docs/17 P0-5): it was only ever texted, so on the mock rail nobody could reach it.
  const [visitUrl, setVisitUrl] = useState<string | null>(null);
  const [visitErr, setVisitErr] = useState<string | null>(null);
  // Job costing (owner/dispatcher): price − clocked labor − expenses,
  // computed in the ledger package server-side. Refreshes with the job.
  const [costing, setCosting] = useState<JobCostingResult | null>(null);
  const canSeeCosting = me?.role === 'owner' || me?.role === 'dispatcher';
  // Job photos (docs/19 #3): the raw upload PUT isn't a command, so it gets
  // its own busy/error pair rather than overloading cmd.busy/cmd.error.
  const [uploading, setUploading] = useState(false);
  const [photoErr, setPhotoErr] = useState<string | null>(null);
  // Private bucket (docs/21 PH1): read URLs are signed server-side per view,
  // so the grid fetches them via photo.list instead of composing public URLs.
  const [photoUrls, setPhotoUrls] = useState<Record<string, string>>({});
  const photoPathsKey = photos.rows.map((p) => p.storage_path).join('|');
  useEffect(() => {
    if (!id || photos.rows.length === 0) { setPhotoUrls({}); return; }
    let alive = true;
    store.client().command('photo.list', { jobId: String(id) })
      .then((rows) => { if (alive) setPhotoUrls(Object.fromEntries(rows.map((r) => [r.path, r.url]).filter(([, u]) => u))); })
      .catch(() => undefined);
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, photoPathsKey]);
  useEffect(() => {
    if (!canSeeCosting || typeof id !== 'string') return;
    let on = true;
    store.client().command('job.costing', { jobId: id }).then((c) => { if (on) setCosting(c); }).catch(() => {});
    return () => { on = false; };
  }, [store, id, canSeeCosting, jobs.rows.length]);

  const job = jobs.rows[0];
  const det = details.rows[0];

  // Who's-free grid: the day being viewed, and a pending (unconfirmed) pick.
  const [gridDate, setGridDate] = useState(() => ymd(new Date()));
  const [pending, setPending] = useState<GridSelection | null>(null);
  const initedFromJob = useRef(false);
  useEffect(() => {
    if (initedFromJob.current || !job) return;
    initedFromJob.current = true;
    if (job.date) setGridDate(job.date);
  }, [job]);
  const dayJobs = useSelect<GridJob>('job_with_assignees', `select=*&date=eq.${gridDate}`);

  if (jobs.loading && !job) return <Loading label={t('job.loading')} />;
  if (!job) return <Empty message={jobs.error ?? t('job.notFound')} />;

  const myAssignment = job.assignees.find((a) => a.user_id === me?.actorId);
  const canDispatch = me?.role === 'owner' || me?.role === 'dispatcher';
  const canWork = canDispatch || Boolean(myAssignment);
  const seesPrices = canDispatch;
  const nextLabel = NEXT_ACTION[job.status];
  const currentLeadId = job.assignees.find((a) => a.role === 'lead')?.user_id ?? job.assignees[0]?.user_id;

  // Would confirming `pending` double-book that person against a job other
  // than this one? Exact ISO overlap, not the grid's coarse slot math —
  // the safety net the grid's own busy cells don't fully cover (a job whose
  // real start/end doesn't land on a slot boundary).
  let conflict: GridJob | null = null;
  if (pending) {
    const startAt = slotToIso(gridDate, pending.slot);
    const endAt = slotEndIso(gridDate, STANDARD_TIME_SLOTS, pending.slot);
    const hit = dayJobs.rows.find((j) => {
      if (j.id === job.id || j.date !== gridDate) return false;
      if (!j.start_at || !j.assignees.some((a) => a.user_id === pending.techId)) return false;
      const je = j.end_at ?? new Date(new Date(j.start_at).getTime() + 120 * 60_000).toISOString();
      return rangesOverlap(startAt, endAt, j.start_at, je);
    });
    conflict = hit ?? null;
  }

  // Item-level ops (docs/17 #8): the server merges into the CURRENT list, so
  // two phones editing at once can't clobber each other's items the way
  // whole-list writes did.
  async function toggleItem(index: number) {
    if (!det) return;
    const item = det.checklist[index];
    if (!item) return;
    await cmd.run('job.updateDetails', { jobId: job.id, patch: { checklistOps: [{ op: 'toggle', text: item.text, done: !item.done }] } });
  }

  async function addItem() {
    if (!det || !newItem.trim()) return;
    const ok = await cmd.run('job.updateDetails', { jobId: job.id, patch: { checklistOps: [{ op: 'add', text: newItem.trim() }] } });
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
      setChangeMsg(t('job.changeSent'));
    } catch {
      setChangeMsg(t('job.changeAddedNoLink'));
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

  async function addPhoto(source: 'camera' | 'library') {
    if (!job) return;
    setPhotoErr(null);
    const perm = source === 'camera'
      ? await ImagePicker.requestCameraPermissionsAsync()
      : await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (!perm.granted) { setPhotoErr(t('job.permissionNeeded')); return; }
    const result = source === 'camera'
      ? await ImagePicker.launchCameraAsync({ quality: 0.7 })
      : await ImagePicker.launchImageLibraryAsync({ quality: 0.7, mediaTypes: ImagePicker.MediaTypeOptions.Images });
    if (result.canceled || !result.assets[0]) return;
    const asset = result.assets[0];
    const contentType = asset.mimeType && asset.mimeType.startsWith('image/') ? asset.mimeType : 'image/jpeg';
    setUploading(true);
    try {
      const up = await cmd.run('photo.requestUpload', { jobId: job.id, contentType });
      if (!up) throw new Error(cmd.error ?? t('job.storageOff'));
      const blob = await (await fetch(asset.uri)).blob();
      const put = await fetch(up.uploadUrl, { method: 'PUT', headers: { 'content-type': contentType }, body: blob });
      if (!put.ok) throw new Error(t('job.uploadFailed'));
      const attached = await cmd.run('photo.attach', { jobId: job.id, path: up.path });
      if (!attached) throw new Error(cmd.error ?? t('job.couldNotSavePhoto'));
      photos.refresh();
    } catch (e) {
      setPhotoErr(e instanceof Error ? e.message : t('job.couldNotUploadPhoto'));
    } finally {
      setUploading(false);
    }
  }

  async function confirmPick() {
    if (!pending) return;
    const startAt = slotToIso(gridDate, pending.slot);
    const endAt = slotEndIso(gridDate, STANDARD_TIME_SLOTS, pending.slot);
    const who = techs.rows.find((tech) => tech.id === pending.techId)?.name ?? t('job.them');
    const sameTech = pending.techId === currentLeadId;
    const ok = sameTech
      ? await cmd.run('job.reschedule', { jobId: job.id, slot: { date: gridDate, startAt, endAt } })
      : await cmd.run('job.assignTechnician', { jobId: job.id, technicianId: pending.techId, slot: { date: gridDate, startAt, endAt } });
    if (ok) {
      notify(sameTech
        ? t('job.movedTo', { day: formatDayLabel(gridDate), slot: pending.slot })
        : t('job.nowOnJob', { name: who, day: formatDayLabel(gridDate), slot: pending.slot }));
      setPending(null);
    }
  }

  return (
    <ScrollView contentContainerStyle={styles.screen}>
      {cmd.error ? <ErrorNote message={cmd.error} onRetry={cmd.clearError} /> : null}

      <Card>
        <View style={styles.head}>
          <View style={{ flex: 1 }}>
            <Text style={styles.title}>{job.title}</Text>
            <Text style={styles.meta}>{job.customer_name} · {job.trade}{job.date ? ` · ${fmtDay(job.date)}` : ` · ${t('job.unscheduled')}`}</Text>
          </View>
          <Badge label={STATUS_LABEL[job.status]} tone={STATUS_TONE[job.status]} />
        </View>
        {nextLabel && (
          <Button
            label={cmd.busy ? t('job.working') : nextLabel}
            onPress={() => void cmd.run('job.advance', { jobId: job.id }).then((out) => {
              if (!out) return;
              if (out.status === 'completed') notify(t('job.closedDraftingInvoice'));
              else notify(t('job.statusUpdated', { status: STATUS_LABEL[out.status as BoardRow['status']] ?? out.status }));
            })}
            disabled={cmd.busy}
          />
        )}
        {job.status === 'unscheduled' && canDispatch && (
          <Text style={styles.hint}>{t('job.pickSlotHint')}</Text>
        )}
        {job.status === 'completed' && (
          <Button
            label={cmd.busy ? t('job.working') : t('job.draftInvoice')}
            onPress={() => void cmd.run('invoice.createFromJob', { jobId: job.id }).then((inv) => {
              if (!inv) return;
              notify(t('job.invoiceDrafted'));
              router.push(`/invoice/${inv.id}`);
            })}
            disabled={cmd.busy}
          />
        )}
        {canDispatch && (job.status === 'completed' || job.status === 'invoiced' || job.status === 'paid') && (
          <>
            <Button
              label={visitUrl ? t('job.freshVisitLink') : t('job.visitSummaryLink')}
              variant="secondary"
              onPress={() => {
                setVisitErr(null);
                store.client().shareLink('visit', job.id)
                  .then((o) => setVisitUrl(o.url))
                  .catch((e: unknown) => setVisitErr(e instanceof Error ? e.message : t('job.visitLinkError')));
              }}
            />
            {visitUrl ? (
              <Text selectable style={styles.hint}>{t('job.visitLinkHint', { url: visitUrl })}</Text>
            ) : null}
            {visitErr ? <ErrorNote message={visitErr} onRetry={() => setVisitErr(null)} /> : null}
          </>
        )}
        <Button label={t('job.openCustomer')} variant="ghost" onPress={() => router.push(`/customer/${job.customer_id}`)} />
      </Card>

      {(job.status === 'unscheduled' || job.status === 'scheduled' || job.status === 'en_route' || job.status === 'in_progress') && (() => {
        const c = cust.rows[0];
        const where = job.address || c?.address || '';
        const phone = (c?.phone ?? '').replace(/[^\d+]/g, '');
        if (!where && !phone && !c?.property_notes) return null;
        return (
          <>
            <SectionLabel>{t('job.gettingThere')}</SectionLabel>
            <Card>
              {c?.property_notes ? (
                <View style={styles.accessNote} accessibilityLabel={t('job.accessNotesA11y', { notes: c.property_notes })}>
                  <Text style={styles.accessLabel}>{t('job.accessNotes')}</Text>
                  <Text style={styles.accessText}>{c.property_notes}</Text>
                </View>
              ) : null}
              {where ? (
                <Pressable onPress={() => void Linking.openURL(`https://maps.google.com/?q=${encodeURIComponent(where)}`)} accessibilityRole="link" accessibilityLabel={t('job.directionsA11y', { address: where })}>
                  <Text style={styles.linkLine}>{t('job.directions', { address: where })}</Text>
                </Pressable>
              ) : null}
              {phone ? (
                <View style={{ flexDirection: 'row', gap: Spacing.md, marginTop: Spacing.xs }}>
                  <Pressable onPress={() => void Linking.openURL(`tel:${phone}`)} accessibilityRole="link" accessibilityLabel={t('job.callA11y', { name: job.customer_name })}>
                    <Text style={styles.linkLine}>{t('job.call', { name: job.customer_name.split(' ')[0] })}</Text>
                  </Pressable>
                  <Pressable onPress={() => void Linking.openURL(`sms:${phone}`)} accessibilityRole="link" accessibilityLabel={t('job.textA11y', { name: job.customer_name })}>
                    <Text style={styles.linkLine}>{t('job.text')}</Text>
                  </Pressable>
                </View>
              ) : null}
            </Card>
          </>
        );
      })()}

      {det && det.line_items.length > 0 && (
        <>
          <SectionLabel>{t('job.scopeOfWork')}</SectionLabel>
          <Card>
            {det.line_items.map((li, i) => (
              <View key={i} style={styles.scopeRow}>
                <Text style={styles.scopeDesc}>
                  {li.description}{li.qty > 1 ? `  ×${li.qty}` : ''}
                  {li.approval === 'pending' ? <Text style={styles.scopePending}>{t('job.awaitingOk')}</Text> : null}
                  {li.approval === 'declined' ? <Text style={styles.scopeDeclined}>{t('job.declinedNotBilled')}</Text> : null}
                </Text>
                {seesPrices && <Text style={styles.scopeAmt}>{fmtCents(li.unit_cents)}{li.qty > 1 ? ' ea' : ''}</Text>}
              </View>
            ))}
          </Card>
        </>
      )}

      {canWork && job.status !== 'invoiced' && job.status !== 'paid' && (
        <>
          <SectionLabel>{t('job.addedWork')}</SectionLabel>
          <Card>
            {changeMsg ? <Text style={styles.changeMsg}>{changeMsg}</Text> : null}
            <Text style={styles.helper}>{t('job.addedWorkHelper')}</Text>
            <View style={styles.addRow}>
              <TextInput
                style={[styles.input, { flex: 1, marginTop: 0 }]}
                placeholder={t('job.addedWorkPlaceholder')}
                placeholderTextColor={Colors.gray}
                value={changeDesc}
                onChangeText={setChangeDesc}
                accessibilityLabel={t('job.addedWorkDescA11y')}
              />
              <TextInput
                style={[styles.input, styles.amtInput]}
                placeholder="$"
                placeholderTextColor={Colors.gray}
                value={changeAmt}
                onChangeText={setChangeAmt}
                keyboardType="decimal-pad"
                accessibilityLabel={t('job.addedWorkPriceA11y')}
              />
            </View>
            <Button label={cmd.busy ? t('job.working') : t('job.askCustomerOk')} variant="secondary" onPress={() => void proposeAddedWork()} disabled={cmd.busy || !changeDesc.trim() || !changeAmt.trim()} />
          </Card>

          <SectionLabel>{t('job.expensesOnJob')}</SectionLabel>
          <Card>
            <Text style={styles.helper}>{t('job.expensesHelper')}</Text>
            <View style={styles.addRow}>
              <TextInput
                style={[styles.input, { flex: 1, marginTop: 0 }]}
                placeholder={t('job.expensePlaceholder')}
                placeholderTextColor={Colors.gray}
                value={expDesc}
                onChangeText={setExpDesc}
                accessibilityLabel={t('job.expenseDescA11y')}
              />
              <TextInput
                style={[styles.input, styles.amtInput]}
                placeholder="$"
                placeholderTextColor={Colors.gray}
                value={expAmt}
                onChangeText={setExpAmt}
                keyboardType="decimal-pad"
                accessibilityLabel={t('job.expenseAmountA11y')}
              />
            </View>
            <Button label={cmd.busy ? t('job.working') : t('job.logExpense')} variant="secondary" onPress={() => void logJobExpense()} disabled={cmd.busy || !expDesc.trim() || !expAmt.trim()} />
          </Card>
        </>
      )}

      {canSeeCosting && costing && costing.priceCents > 0 && (
        <>
          <SectionLabel>{t('job.whatJobMade')}</SectionLabel>
          <Card>
            <View style={styles.costRow}>
              <Text style={styles.costLabel}>{t('job.price')}</Text>
              <Text style={styles.costAmt}>{fmtCents(costing.priceCents)}</Text>
            </View>
            <View style={styles.costRow}>
              <Text style={styles.costLabel}>{t('job.laborHours', { hours: Math.round(costing.laborMinutes / 6) / 10 })}</Text>
              <Text style={styles.costAmt}>−{fmtCents(costing.laborCostCents)}</Text>
            </View>
            <View style={styles.costRow}>
              <Text style={styles.costLabel}>{t('job.expenses')}</Text>
              <Text style={styles.costAmt}>−{fmtCents(costing.expenseCents)}</Text>
            </View>
            <View style={[styles.costRow, styles.costTotal]}>
              <Text style={[styles.costLabel, { fontWeight: '800', color: Colors.ink }]}>{t('job.profit', { margin: costing.marginPct !== null ? ` · ${costing.marginPct}%` : '' })}</Text>
              <Text style={[styles.costAmt, { fontWeight: '800', color: costing.profitCents >= 0 ? Colors.success : Colors.danger }]}>{fmtCents(costing.profitCents)}</Text>
            </View>
            {costing.unratedTechs.length > 0 && (
              <Text style={styles.costWarn}>{t('job.softNumberWarn', { names: costing.unratedTechs.join(', ') })}</Text>
            )}
          </Card>
        </>
      )}

      {det && (
        <>
          <SectionLabel>{t('job.checklist')}</SectionLabel>
          <Card>
            {det.checklist.length === 0 && <Text style={styles.meta}>{t('job.noChecklistYet')}</Text>}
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
                  placeholder={t('job.addStepPlaceholder')}
                  placeholderTextColor={Colors.gray}
                  value={newItem}
                  onChangeText={setNewItem}
                  onSubmitEditing={addItem}
                  accessibilityLabel={t('job.newStepA11y')}
                />
                <Button label={t('job.add')} variant="secondary" onPress={addItem} disabled={cmd.busy || !newItem.trim()} />
              </View>
            )}
          </Card>

          <SectionLabel>{t('job.notes')}</SectionLabel>
          <Card>
            {!editingNotes ? (
              <>
                <Text style={det.notes ? styles.notesText : styles.meta}>{det.notes || t('job.noNotesYet')}</Text>
                {canWork && <Button label={det.notes ? t('job.editNotes') : t('job.addNotes')} variant="ghost" onPress={() => { setNotesDraft(det.notes); setEditingNotes(true); }} />}
              </>
            ) : (
              <>
                <TextInput
                  style={[styles.input, { minHeight: 70 }]}
                  multiline
                  value={notesDraft}
                  onChangeText={setNotesDraft}
                  placeholder={t('job.notesPlaceholder')}
                  placeholderTextColor={Colors.gray}
                  accessibilityLabel={t('job.notesA11y')}
                />
                <Button label={cmd.busy ? t('job.saving') : t('job.saveNotes')} onPress={saveNotes} disabled={cmd.busy} />
                <Button label={t('job.cancel')} variant="ghost" onPress={() => setEditingNotes(false)} />
              </>
            )}
          </Card>
        </>
      )}

      <SectionLabel>{t('job.crewOnVisit')}</SectionLabel>
      <Card>
        {job.assignees.length === 0 ? (
          <Text style={styles.meta}>{t('job.noOneAssignedYet')}</Text>
        ) : (
          job.assignees.map((a) => (
            <View key={a.user_id} style={styles.assigneeRow}>
              <Text style={styles.assigneeName}>{a.name}</Text>
              <Badge label={a.role === 'lead' ? t('job.lead') : t('job.member')} tone={a.role === 'lead' ? 'success' : 'info'} />
              <Text style={styles.meta}>
                {a.clock_out_at ? t('job.clockedOut') : a.clock_in_at ? t('job.onTheClock') : t('job.notClockedIn')}
              </Text>
            </View>
          ))
        )}
        {myAssignment && !myAssignment.clock_out_at && (
          <Button
            label={cmd.busy ? t('job.working') : myAssignment.clock_in_at ? t('job.clockOut') : t('job.clockIn')}
            variant="secondary"
            onPress={() => void cmd.run(myAssignment.clock_in_at ? 'job.clockOut' : 'job.clockIn', { jobId: job.id })}
            disabled={cmd.busy}
          />
        )}
      </Card>

      {canWork && (
        <>
          <SectionLabel>{t('job.photos')}</SectionLabel>
          <Card>
            <Text style={styles.helper}>{t('job.photosHelper')}</Text>
            {photoErr ? <ErrorNote message={photoErr} onRetry={() => setPhotoErr(null)} /> : null}
            <View style={styles.addRow}>
              <Button label={uploading ? t('job.uploading') : t('job.takePhoto')} variant="secondary" onPress={() => void addPhoto('camera')} disabled={uploading} />
              <Button label={t('job.choosePhoto')} variant="ghost" onPress={() => void addPhoto('library')} disabled={uploading} />
            </View>
            {photos.rows.length === 0 && !uploading ? <Text style={styles.meta}>{t('job.noPhotosYet')}</Text> : null}
            <View style={styles.photoGrid}>
              {photos.rows.map((p) => (
                <View key={p.id} style={styles.photoTile}>
                  {photoUrls[p.storage_path] ? <Image source={{ uri: photoUrls[p.storage_path] }} style={styles.photoThumb} /> : <View style={styles.photoThumb} />}
                  {p.customer_visible ? <Badge label={t('job.customerCanSee')} tone="success" /> : null}
                  <View style={styles.photoActions}>
                    {canDispatch && (
                      <Pressable onPress={() => void cmd.run('photo.setVisibility', { photoId: p.id, customerVisible: !p.customer_visible })} disabled={cmd.busy}>
                        <Text style={styles.photoAction}>{p.customer_visible ? t('job.hideFromCustomer') : t('job.showToCustomer')}</Text>
                      </Pressable>
                    )}
                    {(canDispatch || p.created_by === me?.actorId) && (
                      <Pressable onPress={() => void cmd.run('photo.remove', { photoId: p.id })} disabled={cmd.busy}>
                        <Text style={[styles.photoAction, styles.photoRemove]}>{t('job.remove')}</Text>
                      </Pressable>
                    )}
                  </View>
                </View>
              ))}
            </View>
          </Card>
        </>
      )}

      {canDispatch && !['completed', 'invoiced', 'paid'].includes(job.status) && (
        <>
          <SectionLabel>{t('job.dispatchPickTime')}</SectionLabel>
          <Card>
            <View style={styles.dayNavRow}>
              <Pressable
                onPress={() => { setGridDate((d) => addDaysStr(d, -1)); setPending(null); }}
                accessibilityRole="button"
                accessibilityLabel={t('job.previousDay')}
                style={styles.dayNavBtn}
              >
                <Text style={styles.dayNavText}>‹</Text>
              </Pressable>
              <Text style={styles.dayLabel}>{formatDayLabel(gridDate)}</Text>
              <Pressable
                onPress={() => { setGridDate((d) => addDaysStr(d, 1)); setPending(null); }}
                accessibilityRole="button"
                accessibilityLabel={t('job.nextDay')}
                style={styles.dayNavBtn}
              >
                <Text style={styles.dayNavText}>›</Text>
              </Pressable>
            </View>
            {dayJobs.error ? <ErrorNote message={dayJobs.error} onRetry={dayJobs.refresh} /> : null}
            <AvailabilityGrid
              date={gridDate}
              people={techs.rows}
              jobs={dayJobs.rows}
              excludeJobId={job.id}
              selected={pending}
              onPick={(techId, slot) => setPending({ techId, slot })}
            />
            {pending && (
              <View style={styles.confirmBox}>
                <Text style={styles.confirmText}>
                  {t('job.confirmAt', { name: (techs.rows.find((tech) => tech.id === pending.techId)?.name) ?? t('job.thisPerson'), day: formatDayLabel(gridDate), slot: pending.slot })}
                </Text>
                {conflict && (
                  <Text style={styles.conflictText}>
                    {t('job.doubleBookWarn', { title: conflict.title })}
                  </Text>
                )}
                <Button
                  label={cmd.busy ? t('job.working') : conflict ? t('job.doubleBookAnyway') : t('job.confirm')}
                  variant={conflict ? 'danger' : 'primary'}
                  onPress={() => void confirmPick()}
                  disabled={cmd.busy}
                />
                <Button label={t('job.cancel')} variant="ghost" onPress={() => setPending(null)} />
              </View>
            )}
          </Card>
        </>
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  accessNote: { backgroundColor: Colors.warningBg, borderRadius: Radius.md, padding: Spacing.sm, marginBottom: Spacing.sm },
  accessLabel: { fontSize: FontSizes.xs, fontWeight: '700', color: Colors.warning, textTransform: 'uppercase', letterSpacing: 0.6 },
  accessText: { color: Colors.ink, marginTop: 2, fontSize: FontSizes.base },
  linkLine: { color: Colors.accent, fontWeight: '700', paddingVertical: Spacing.xs, minHeight: 32 },
  scopePending: { color: Colors.warning, fontSize: FontSizes.xs, fontWeight: '700' },
  scopeDeclined: { color: Colors.gray, fontSize: FontSizes.xs, fontWeight: '700' },
  helper: { fontSize: FontSizes.xs, color: Colors.slate, marginBottom: Spacing.sm, lineHeight: 17 },
  changeMsg: { fontSize: FontSizes.xs, color: Colors.success, fontWeight: '700', marginBottom: Spacing.sm },
  amtInput: { width: 84, marginTop: 0 },
  costRow: { flexDirection: 'row', justifyContent: 'space-between', paddingVertical: 5 },
  costLabel: { fontSize: FontSizes.sm, color: Colors.slate },
  costAmt: { fontSize: FontSizes.sm, color: Colors.ink, fontVariant: ['tabular-nums'] },
  costTotal: { borderTopWidth: 1, borderTopColor: Colors.line, marginTop: 4, paddingTop: 9 },
  costWarn: { fontSize: FontSizes.xs, color: Colors.warning, lineHeight: 16, marginTop: Spacing.sm },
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
  dayNavRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: Spacing.lg, marginBottom: Spacing.sm },
  dayNavBtn: { paddingHorizontal: Spacing.md, paddingVertical: Spacing.xs, backgroundColor: Colors.paper, borderRadius: Radius.pill },
  dayNavText: { fontSize: FontSizes.lg, fontWeight: '900', color: Colors.navy },
  dayLabel: { fontSize: FontSizes.sm, fontWeight: '800', color: Colors.ink, minWidth: 120, textAlign: 'center' },
  confirmBox: { marginTop: Spacing.sm, borderTopWidth: 1, borderTopColor: Colors.line, paddingTop: Spacing.sm },
  confirmText: { fontSize: FontSizes.sm, fontWeight: '700', color: Colors.ink, marginBottom: Spacing.xs },
  conflictText: { fontSize: FontSizes.xs, fontWeight: '700', color: Colors.danger, marginBottom: Spacing.sm, lineHeight: 17 },
  photoGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.sm, marginTop: Spacing.sm },
  photoTile: { width: 108 },
  photoThumb: { width: 108, height: 108, borderRadius: Radius.md, backgroundColor: Colors.paper },
  photoActions: { marginTop: 2 },
  photoAction: { fontSize: FontSizes.xs, fontWeight: '700', color: Colors.accent, paddingVertical: 2 },
  photoRemove: { color: Colors.danger },
});

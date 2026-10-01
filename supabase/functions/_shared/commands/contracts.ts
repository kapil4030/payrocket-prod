// The COMMAND CONTRACTS — one typed map from command name to its input and
// result shapes, derived from the same modules the registry dispatches to, so
// the map cannot drift from the behaviour without the compiler noticing.
//
// This file is types only (everything re-exported is erased at runtime), which
// is what lets @field-os/client import it across the workspace boundary
// without pulling any server code into the app bundle.
//
// Registry (registry.ts) is the runtime side of this contract; the test
// commands-platform.test.ts asserts the two agree on the set of names.

import type { LineItemIn } from './context.ts';
import type { CreateCustomerInput, CustomerRow, UpdateCustomerInput } from './customers.ts';
import type { ConvertLeadInput, ConvertLeadResult, CreateLeadInput, LeadRow } from './leads.ts';
import type { ApproveEstimateResult, CreateEstimateInput, EstimateRow, UpdateEstimateInput } from './estimates.ts';
import type { AssignCrewInput, ChecklistItem, CrewRow, JobRow, UpdateJobDetailsInput } from './jobs.ts';
import type { SettingsRow, TightenTrustInput, TrustDialRow, UpdateSettingsInput } from './settings.ts';
import type { SiteRow, UpdateSiteInput } from './site.ts';
import type { InvoiceRow, RecordPaymentResult, RefundResult } from './invoices.ts';
import type { AdjustInvoiceResult, ReversePaymentResult } from './adjustments.ts';
import type { SiteDraftInput, SiteDraftResult } from './site-ai.ts';
import type { ProposalRow } from './proposals.ts';
import type { DraftFromWordsInput, DraftFromWordsResult, PriceBookItemRow, SavePriceBookItemInput } from './pricebook.ts';
import type { LogExpenseInput, LogExpenseResult } from './expenses.ts';
import type { DecideChangeResult, ProposeChangeInput, ProposeChangeResult } from './changes.ts';
import type { BusinessPulse } from '../metrics.ts';
import type { JobCostingResult } from './costing.ts';
import type { ExportJournalInput, ExportJournalResult } from './export.ts';
import type { MeResult } from './me.ts';
import type { SignupInput, SignupResult } from './signup.ts';
import type { CreateUserInput, StaffRow } from './users.ts';
import type { AcceptResult, InviteResult } from '../invites.ts';
import type { PushTokenRow, RegisterPushTokenInput } from './pushTokens.ts';
import type { ShareKind, ShareLink } from '../share.ts';
import type { ApplyPlanInput, ApplyPlanResult, PlanWeekInput, PlanWeekResult, PlannedMove } from './schedule.ts';
import type { SeedExamplesResult } from './seed.ts';
import type { MessageRow, ThreadKey } from './messages.ts';
import type { AddTimeOffInput, TimeOffRow } from './timeoff.ts';
import type { CrewUtilizationRow, ReportRangeInput, TechPerformanceRow } from './reports.ts';
import type { ImportCustomersInput, ImportCustomersResult } from './import.ts';
import type { PayoutAvailability, PayoutRow } from './payouts.ts';
import type { SearchHit, SearchResult } from './search.ts';
import type { CreatePlanInput, ServicePlanRow } from './plans.ts';
import type { NotifyPrefs } from './notify.ts';
import type { AttachPhotoInput, JobPhotoRow, ListPhotosInput, RemovePhotoInput, RequestPhotoUploadInput, RequestPhotoUploadResult, SetPhotoVisibilityInput } from './photos.ts';
import type { JobTemplateRow, SaveJobTemplateInput } from './templates.ts';

export type {
  LineItemIn,
  CreateCustomerInput, CustomerRow, UpdateCustomerInput,
  ConvertLeadInput, ConvertLeadResult, CreateLeadInput, LeadRow,
  ApproveEstimateResult, CreateEstimateInput, EstimateRow, UpdateEstimateInput,
  AssignCrewInput, CrewRow, JobRow, ChecklistItem, UpdateJobDetailsInput,
  SettingsRow, UpdateSettingsInput, TightenTrustInput, TrustDialRow,
  SiteRow, UpdateSiteInput,
  InvoiceRow,
  ProposalRow,
  MeResult,
  // tenant.signup is the one PRE-IDENTITY call (no app_user yet), so it lives
  // outside CommandContracts; the Edge wrapper special-cases it.
  SignupInput, SignupResult,
  CreateUserInput, StaffRow,
  // Invite flow: user.invite (normal identity, carries the signing secret) and
  // user.acceptInvite (pre-identity) live beside tenant.signup in the wrapper.
  InviteResult, AcceptResult,
  // share.link mints the customer-facing link (wrapper special-case, secret-bearing).
  ShareKind, ShareLink,
  ApplyPlanInput, ApplyPlanResult, PlanWeekInput, PlanWeekResult, PlannedMove,
  PriceBookItemRow, SavePriceBookItemInput,
  BusinessPulse,
  JobCostingResult, ExportJournalInput, ExportJournalResult,
  SeedExamplesResult,
  DraftFromWordsInput, DraftFromWordsResult,
  LogExpenseInput, LogExpenseResult,
  ProposeChangeInput, ProposeChangeResult, DecideChangeResult,
  MessageRow, ThreadKey,
  AddTimeOffInput, TimeOffRow,
  CrewUtilizationRow, ReportRangeInput, TechPerformanceRow,
  ImportCustomersInput, ImportCustomersResult,
  SearchHit, SearchResult,
  CreatePlanInput, ServicePlanRow,
  NotifyPrefs,
  RequestPhotoUploadInput, RequestPhotoUploadResult, AttachPhotoInput, SetPhotoVisibilityInput, RemovePhotoInput, JobPhotoRow,
  SaveJobTemplateInput, JobTemplateRow,
  RegisterPushTokenInput, PushTokenRow,
};

/** A calendar slot as the job commands take it. */
export interface SlotIn {
  date: string; // YYYY-MM-DD
  startAt?: string;
  endAt?: string;
}

/**
 * Every command the `commands` Edge Function accepts: POST /commands/<name>
 * with `input` as the JSON body; a 200 carries `{ ok: true, result }`.
 * Shapes mirror the registry rows exactly (registry.ts).
 */
export interface CommandContracts {
  'me.get': { input: Record<string, never>; result: MeResult };
  'tenant.seedExamples': { input: Record<string, never>; result: SeedExamplesResult };
  'user.create': { input: CreateUserInput; result: StaffRow };
  'user.setNotifyPrefs': { input: { userId?: string; prefs: NotifyPrefs }; result: { userId: string; prefs: NotifyPrefs } };
  'user.registerPushToken': { input: RegisterPushTokenInput; result: PushTokenRow };
  'user.unregisterPushToken': { input: { expoToken: string }; result: { removed: boolean } };

  'customer.create': { input: CreateCustomerInput; result: CustomerRow };
  'customer.update': { input: { customerId: string; patch: UpdateCustomerInput }; result: CustomerRow };
  'customer.portalLink': { input: { customerId: string }; result: { code: string; url: string | null; expiresAt: string } };
  'customer.revokeLinks': { input: { customerId: string }; result: { linkEpoch: number } };
  'customer.import': { input: ImportCustomersInput; result: ImportCustomersResult };
  'search.query': { input: { q: string }; result: SearchResult };

  'plan.create': { input: CreatePlanInput; result: ServicePlanRow };
  'plan.cancel': { input: { planId: string }; result: ServicePlanRow };
  'plan.list': { input: { customerId?: string }; result: ServicePlanRow[] };

  'message.send': { input: ThreadKey & { body: string }; result: MessageRow };
  'message.list': { input: ThreadKey & { limit?: number }; result: MessageRow[] };
  'message.markRead': { input: ThreadKey; result: { marked: number } };

  'timeOff.add': { input: AddTimeOffInput; result: TimeOffRow };
  'timeOff.remove': { input: { timeOffId: string }; result: void };
  'timeOff.list': { input: { from?: string; to?: string }; result: TimeOffRow[] };

  'lead.create': { input: CreateLeadInput; result: LeadRow };
  'lead.convert': { input: { leadId: string } & ConvertLeadInput; result: ConvertLeadResult };
  'lead.archive': { input: { leadId: string }; result: void };

  'estimate.create': { input: CreateEstimateInput; result: EstimateRow };
  'estimate.update': { input: { estimateId: string; patch: UpdateEstimateInput }; result: EstimateRow };
  'estimate.send': { input: { estimateId: string }; result: EstimateRow };
  'estimate.approve': { input: { estimateId: string }; result: ApproveEstimateResult };
  'estimate.decline': { input: { estimateId: string }; result: EstimateRow };

  'pricebook.save': { input: SavePriceBookItemInput; result: PriceBookItemRow };
  'estimate.draftFromWords': { input: DraftFromWordsInput; result: DraftFromWordsResult };
  'expense.log': { input: LogExpenseInput; result: LogExpenseResult };
  'job.proposeChange': { input: ProposeChangeInput; result: ProposeChangeResult };
  'job.decideChange': { input: { jobId: string; approved: boolean }; result: DecideChangeResult };

  'metrics.pulse': { input: Record<string, never>; result: BusinessPulse };

  'job.costing': { input: { jobId: string }; result: JobCostingResult };
  'report.techPerformance': { input: ReportRangeInput; result: { from: string; to: string; rows: TechPerformanceRow[] } };
  'report.crewUtilization': { input: ReportRangeInput; result: { from: string; to: string; rows: CrewUtilizationRow[] } };
  'user.setRate': { input: { userId: string; hourlyRateCents: number }; result: StaffRow };
  'ledger.exportJournal': { input: ExportJournalInput; result: ExportJournalResult };

  'crew.create': { input: { name: string; memberIds: string[]; leadId: string; color?: string }; result: CrewRow };
  'crew.update': { input: { crewId: string; patch: { name?: string; color?: string; leadId?: string; memberIds?: string[] } }; result: CrewRow };
  'crew.deactivate': { input: { crewId: string }; result: void };
  'settings.update': { input: UpdateSettingsInput; result: SettingsRow };
  'settings.trust': { input: TightenTrustInput; result: TrustDialRow };
  'site.get': { input: Record<string, never>; result: SiteRow };
  'site.update': { input: UpdateSiteInput; result: SiteRow };
  'site.aiDraft': { input: SiteDraftInput; result: SiteDraftResult };
  'job.updateDetails': { input: { jobId: string; patch: UpdateJobDetailsInput }; result: { notes: string; checklist: ChecklistItem[] } };

  'job.clockIn': { input: { jobId: string }; result: void };
  'job.clockOut': { input: { jobId: string }; result: { minutes: number } };
  'job.assignCrew': { input: { jobId: string } & AssignCrewInput; result: JobRow };
  'job.assignTechnician': { input: { jobId: string; technicianId: string; slot?: Partial<SlotIn> }; result: JobRow };
  'job.advance': { input: { jobId: string }; result: JobRow };
  'job.reschedule': { input: { jobId: string; slot: SlotIn }; result: JobRow };

  'schedule.planWeek': { input: PlanWeekInput; result: PlanWeekResult };
  'schedule.applyPlan': { input: ApplyPlanInput; result: ApplyPlanResult };

  'payout.availability': { input: { technicianId?: string }; result: PayoutAvailability };
  'payout.request': { input: { amountCents: number; technicianId?: string }; result: PayoutRow };
  'payout.approve': { input: { payoutId: string }; result: PayoutRow };
  'payout.list': { input: { technicianId?: string }; result: PayoutRow[] };

  'proposal.approve': { input: { proposalId: string }; result: ProposalRow };
  'proposal.dismiss': { input: { proposalId: string }; result: ProposalRow };

  'invoice.createFromJob': { input: { jobId: string }; result: InvoiceRow };
  'invoice.create': { input: { customerId: string; title: string; lineItems: LineItemIn[] }; result: InvoiceRow };
  'invoice.send': { input: { invoiceId: string }; result: InvoiceRow };
  'invoice.refund': { input: { invoiceId: string; /** 0031: part refund of a paid invoice; omitted = refund everything */ amountCents?: number; reason?: string }; result: RefundResult };
  'invoice.adjust': { input: { invoiceId: string; amountCents: number; reason: string }; result: AdjustInvoiceResult };
  'payment.reverse': { input: { paymentId: string; reason: string }; result: ReversePaymentResult };
  'invoice.void': { input: { invoiceId: string }; result: InvoiceRow };
  'payment.record': { input: { invoiceId: string; method: 'card' | 'ach' | 'check' | 'cash'; /** O16: part payment; omitted = the whole balance */ amountCents?: number }; result: RecordPaymentResult };

  'photo.requestUpload': { input: RequestPhotoUploadInput; result: RequestPhotoUploadResult };
  'photo.attach': { input: AttachPhotoInput; result: JobPhotoRow };
  'photo.setVisibility': { input: SetPhotoVisibilityInput; result: JobPhotoRow };
  'photo.list': { input: ListPhotosInput; result: JobPhotoRow[] };
  'photo.remove': { input: RemovePhotoInput; result: { id: string } };

  'template.save': { input: SaveJobTemplateInput; result: JobTemplateRow };
}

export type CommandName = keyof CommandContracts;

/** Every command name, as data — the compiler holds this equal to the map's
 * keys, and commands-platform.test.ts holds it equal to the registry's. */
export const COMMAND_NAMES = [
  'me.get', 'user.create', 'user.setNotifyPrefs', 'user.registerPushToken', 'user.unregisterPushToken', 'tenant.seedExamples',
  'customer.create', 'customer.update', 'customer.portalLink', 'customer.revokeLinks', 'customer.import', 'search.query',
  'plan.create', 'plan.cancel', 'plan.list',
  'message.send', 'message.list', 'message.markRead',
  'timeOff.add', 'timeOff.remove', 'timeOff.list',
  'lead.create', 'lead.convert', 'lead.archive',
  'estimate.create', 'estimate.update', 'estimate.send', 'estimate.approve', 'estimate.decline',
  'pricebook.save', 'estimate.draftFromWords', 'expense.log', 'job.proposeChange', 'job.decideChange',
  'metrics.pulse',
  'job.costing', 'user.setRate', 'ledger.exportJournal',
  'report.techPerformance', 'report.crewUtilization',
  'crew.create', 'crew.update', 'crew.deactivate', 'settings.update', 'settings.trust', 'site.get', 'site.update', 'site.aiDraft', 'job.updateDetails',
  'job.clockIn', 'job.clockOut', 'job.assignCrew', 'job.assignTechnician', 'job.advance', 'job.reschedule',
  'schedule.planWeek', 'schedule.applyPlan',
  'payout.availability', 'payout.request', 'payout.approve', 'payout.list',
  'proposal.approve', 'proposal.dismiss',
  'invoice.createFromJob', 'invoice.create', 'invoice.send', 'invoice.refund', 'invoice.void', 'payment.record', 'invoice.adjust', 'payment.reverse',
  'photo.requestUpload', 'photo.attach', 'photo.setVisibility', 'photo.remove', 'photo.list',
  'template.save',
] as const satisfies readonly CommandName[];

// If a contract row exists with no entry above, this line refuses to compile.
type _AllNamesListed = CommandName extends (typeof COMMAND_NAMES)[number] ? true : never;
const _allNamesListed: _AllNamesListed = true;
void _allNamesListed;
export type CommandInput<N extends CommandName> = CommandContracts[N]['input'];
export type CommandResult<N extends CommandName> = CommandContracts[N]['result'];

/** The wire envelope the Edge Function returns (commands/index.ts). */
export type CommandOk<N extends CommandName> = { ok: true; result: CommandResult<N> };
export interface CommandFailure {
  error: string;
  /** CommandError code when the refusal came from a command; absent on transport/auth errors. */
  code?: string;
}

// The command registry — one place that names every command the app may post.
// The Edge wrapper resolves the actor, opens the transaction, and dispatches
// here; each entry is a thin arrow onto the tested command modules. Adding a
// command = one import + one row (+ its contract tests).

import type { CommandCtx } from './context.ts';
import { CommandError } from './context.ts';
import { createCustomer, customerPortalLink, revokeCustomerLinks, updateCustomer } from './customers.ts';
import { archiveLead, convertLead, createLead } from './leads.ts';
import { approveEstimate, createEstimate, declineEstimate, sendEstimate, updateEstimate } from './estimates.ts';
import { advanceJobStatus, assignCrew, assignTechnician, clockIn, clockOut, createCrew, deactivateCrew, rescheduleJob, updateCrew, updateJobDetails } from './jobs.ts';
import { tightenTrust, updateSettings } from './settings.ts';
import { getSite, updateSite } from './site.ts';
import { createInvoice, createInvoiceFromJob, recordPayment, sendInvoice, voidInvoice, refundInvoice } from './invoices.ts';
import { adjustInvoice, reversePayment } from './adjustments.ts';
import { draftSiteCopy } from './site-ai.ts';
import { approveProposal, dismissProposal } from './proposals.ts';
import { draftFromWords, savePriceBookItem } from './pricebook.ts';
import { logExpense } from './expenses.ts';
import { decideJobChange, proposeChange } from './changes.ts';
import { computeBusinessPulse } from '../metrics.ts';
import { jobCosting } from './costing.ts';
import { exportJournal } from './export.ts';
import { requireRole } from './context.ts';
import { getMe } from './me.ts';
import { createUser, setUserRate } from './users.ts';
import { applyPlan, planWeekCommand } from './schedule.ts';
import { seedExamples } from './seed.ts';
import { listMessages, markThreadRead, sendMessage } from './messages.ts';
import { addTimeOff, listTimeOff, removeTimeOff } from './timeoff.ts';
import { crewUtilization, techPerformance } from './reports.ts';
import { importCustomers } from './import.ts';
import { approvePayout, listPayouts, payoutAvailability, requestPayout } from './payouts.ts';
import { searchQuery } from './search.ts';
import { cancelPlan, createPlan, listPlans } from './plans.ts';
import { setNotifyPrefs } from './notify.ts';
import { attachPhoto, listPhotos, removePhoto, requestPhotoUpload, setPhotoVisibility } from './photos.ts';
import { saveJobTemplate } from './templates.ts';
import { registerPushToken, unregisterPushToken } from './pushTokens.ts';

/* eslint-disable @typescript-eslint/no-explicit-any */
type Handler = (ctx: CommandCtx, input: any) => Promise<unknown>;

export const COMMANDS: Record<string, Handler> = {
  'me.get': (ctx) => getMe(ctx),
  'tenant.seedExamples': (ctx) => seedExamples(ctx),
  'user.create': (ctx, i) => createUser(ctx, i),
  'user.setNotifyPrefs': (ctx, i) => setNotifyPrefs(ctx, i ?? {}),
  'user.registerPushToken': (ctx, i) => registerPushToken(ctx, i ?? {}),
  'user.unregisterPushToken': (ctx, i) => unregisterPushToken(ctx, i ?? {}),

  'customer.create': (ctx, i) => createCustomer(ctx, i),
  'customer.update': (ctx, i) => updateCustomer(ctx, i?.customerId, i?.patch ?? {}),
  'customer.portalLink': (ctx, i) => customerPortalLink(ctx, i?.customerId),
  'customer.revokeLinks': (ctx, i) => revokeCustomerLinks(ctx, i?.customerId),
  'customer.import': (ctx, i) => importCustomers(ctx, i ?? {}),
  'search.query': (ctx, i) => searchQuery(ctx, i ?? {}),

  'plan.create': (ctx, i) => createPlan(ctx, i),
  'plan.cancel': (ctx, i) => cancelPlan(ctx, i?.planId),
  'plan.list': (ctx, i) => listPlans(ctx, i ?? {}),

  'message.send': (ctx, i) => sendMessage(ctx, i ?? {}),
  'message.list': (ctx, i) => listMessages(ctx, i ?? {}),
  'message.markRead': (ctx, i) => markThreadRead(ctx, i ?? {}),

  'timeOff.add': (ctx, i) => addTimeOff(ctx, i ?? {}),
  'timeOff.remove': (ctx, i) => removeTimeOff(ctx, i?.timeOffId),
  'timeOff.list': (ctx, i) => listTimeOff(ctx, i ?? {}),

  'lead.create': (ctx, i) => createLead(ctx, i),
  'lead.convert': (ctx, i) => convertLead(ctx, i?.leadId, i ?? {}),
  'lead.archive': (ctx, i) => archiveLead(ctx, i?.leadId),

  'estimate.create': (ctx, i) => createEstimate(ctx, i),
  'estimate.update': (ctx, i) => updateEstimate(ctx, i?.estimateId, i?.patch ?? {}),
  'estimate.send': (ctx, i) => sendEstimate(ctx, i?.estimateId),
  'estimate.approve': (ctx, i) => approveEstimate(ctx, i?.estimateId),
  'estimate.decline': (ctx, i) => declineEstimate(ctx, i?.estimateId),

  'pricebook.save': (ctx, i) => savePriceBookItem(ctx, i),
  'estimate.draftFromWords': (ctx, i) => draftFromWords(ctx, i),
  'expense.log': (ctx, i) => logExpense(ctx, i),
  'job.proposeChange': (ctx, i) => proposeChange(ctx, i),
  'job.decideChange': (ctx, i) => decideJobChange(ctx, i?.jobId, i?.approved === true),

  'metrics.pulse': (ctx) => {
    requireRole(ctx, ['owner', 'dispatcher']);
    return computeBusinessPulse(ctx.db, ctx.tenantId, ctx.now());
  },

  'job.costing': (ctx, i) => jobCosting(ctx, i?.jobId),
  'report.techPerformance': (ctx, i) => techPerformance(ctx, i ?? {}),
  'report.crewUtilization': (ctx, i) => crewUtilization(ctx, i ?? {}),
  'user.setRate': (ctx, i) => setUserRate(ctx, i?.userId, i?.hourlyRateCents),
  'ledger.exportJournal': (ctx, i) => exportJournal(ctx, i ?? {}),

  'crew.create': (ctx, i) => createCrew(ctx, i),
  'crew.update': (ctx, i) => updateCrew(ctx, i?.crewId, i?.patch ?? {}),
  'crew.deactivate': (ctx, i) => deactivateCrew(ctx, i?.crewId),
  'settings.update': (ctx, i) => updateSettings(ctx, i ?? {}),
  'settings.trust': (ctx, i) => tightenTrust(ctx, i),
  'site.get': (ctx) => getSite(ctx),
  'site.update': (ctx, i) => updateSite(ctx, i ?? {}),
  'site.aiDraft': (ctx, i) => draftSiteCopy(ctx, i ?? {}),
  'job.updateDetails': (ctx, i) => updateJobDetails(ctx, i?.jobId, i?.patch ?? {}),
  'job.clockIn': (ctx, i) => clockIn(ctx, i?.jobId),
  'job.clockOut': (ctx, i) => clockOut(ctx, i?.jobId),
  'job.assignCrew': (ctx, i) => assignCrew(ctx, i?.jobId, i),
  'job.assignTechnician': (ctx, i) => assignTechnician(ctx, i?.jobId, i?.technicianId, i?.slot),
  'job.advance': (ctx, i) => advanceJobStatus(ctx, i?.jobId),
  'job.reschedule': (ctx, i) => rescheduleJob(ctx, i?.jobId, i?.slot),

  'schedule.planWeek': (ctx, i) => planWeekCommand(ctx, i ?? {}),
  'schedule.applyPlan': (ctx, i) => applyPlan(ctx, i),

  'payout.availability': (ctx, i) => payoutAvailability(ctx, i?.technicianId),
  'payout.request': (ctx, i) => requestPayout(ctx, i ?? {}),
  'payout.approve': (ctx, i) => approvePayout(ctx, i?.payoutId),
  'payout.list': (ctx, i) => listPayouts(ctx, i?.technicianId),
  'proposal.approve': (ctx, i) => approveProposal(ctx, i?.proposalId),
  'proposal.dismiss': (ctx, i) => dismissProposal(ctx, i?.proposalId),

  'invoice.createFromJob': (ctx, i) => createInvoiceFromJob(ctx, i?.jobId),
  'invoice.create': (ctx, i) => createInvoice(ctx, i),
  'invoice.refund': (ctx, i) => refundInvoice(ctx, i?.invoiceId, { amountCents: i?.amountCents, reason: i?.reason }),
  'invoice.adjust': (ctx, i) => adjustInvoice(ctx, i),
  'payment.reverse': (ctx, i) => reversePayment(ctx, i),
  'invoice.send': (ctx, i) => sendInvoice(ctx, i?.invoiceId),
  'invoice.void': (ctx, i) => voidInvoice(ctx, i?.invoiceId),
  'payment.record': (ctx, i) => recordPayment(ctx, i),

  'photo.requestUpload': (ctx, i) => requestPhotoUpload(ctx, i),
  'photo.attach': (ctx, i) => attachPhoto(ctx, i),
  'photo.setVisibility': (ctx, i) => setPhotoVisibility(ctx, i),
  'photo.list': (ctx, i) => listPhotos(ctx, i),
  'photo.remove': (ctx, i) => removePhoto(ctx, i),

  'template.save': (ctx, i) => saveJobTemplate(ctx, i),
};

export async function dispatch(name: string, ctx: CommandCtx, input: unknown): Promise<unknown> {
  const handler = COMMANDS[name];
  if (!handler) throw new CommandError('unknown_command', `no such command: ${name}`);
  return handler(ctx, input ?? {});
}

/** CommandError code → HTTP status, used by the Edge wrapper and tested here. */
export function statusFor(code: string): number {
  switch (code) {
    case 'unauthorized': return 401;
    case 'forbidden':
    case 'lead_only': return 403;
    case 'not_found':
    case 'unknown_command': return 404;
    default: return 422;
  }
}

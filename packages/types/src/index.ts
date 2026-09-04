/**
 * Payrocket domain model — the wedge spine only (docs/01 "The spine", docs/03 tables).
 *
 * One interface per Postgres table in supabase/migrations/0001_init.sql, same
 * column names (camelCased), same enums. Money is integer cents end to end;
 * dollars exist only at the display edge (`toCents` / `fromCents` in ledger).
 * Ids are ULIDs (`newId()`), time-ordered text.
 *
 * Shared by every package and app; imports only from the two pure packages.
 * Everything the prototype's src/types/index.ts had beyond the spine (payroll,
 * time-off, chat, cards, website builder, connectors…) is deliberately absent —
 * add a row here only with a PRD row (docs/01) and a migration.
 */
import type { LedgerEventKind, PaymentMethod } from '@field-os/ledger';
import type { AgentAction, DomainEvent, TrustLevel } from '@field-os/agent';

export { newId, isUlid } from './ulid.ts';
export type { LedgerEventKind, PaymentMethod, AgentAction, DomainEvent, TrustLevel };

/** Integer cents. Never a float, never dollars. */
export type Cents = number;
/** 26-char Crockford base32 ULID. */
export type Ulid = string;
/** ISO-8601 timestamp (Postgres timestamptz). */
export type Timestamp = string;
/** YYYY-MM-DD (Postgres date). */
export type CalendarDate = string;

export type Role = 'owner' | 'dispatcher' | 'technician' | 'customer';
export type CustomerFlag = 'none' | 'frustrated' | 'vip';
export type JobStatus = 'unscheduled' | 'scheduled' | 'en_route' | 'in_progress' | 'completed' | 'invoiced' | 'paid';
export type EstimateStatus = 'draft' | 'sent' | 'approved' | 'declined' | 'expired';
export type InvoiceStatus = 'draft' | 'sent' | 'paid' | 'overdue' | 'void';
export type PaymentStatus = 'pending' | 'succeeded' | 'failed' | 'refunded';
export type PaymentRail = 'stripe' | 'wisetack' | 'manual';
export type PayoutStatus = 'requested' | 'approved' | 'sent' | 'settled' | 'failed';
export type PayoutDestination = 'card' | 'bank';
export type PayoutSpeed = 'instant' | 'standard';
export type FeePayer = 'technician' | 'business';
export type AdvanceStatus = 'offered' | 'accepted' | 'funded' | 'repaying' | 'repaid' | 'expired' | 'declined';
export type ProposalStatus = 'pending' | 'executed' | 'approved' | 'dismissed' | 'failed';

/** Owner's trust dial: per action kind, may only tighten (auto → draft → human). Invariant 11. */
export type TrustOverrides = Partial<Record<AgentAction['kind'], TrustLevel>>;

export interface LineItem {
  description: string;
  qty: number;
  unitCents: Cents;
}

export interface Tenant {
  id: Ulid;
  name: string;
  slug: string;
  trades: string[];
  stripeAccountId: string | null;
  stripeFinancialAccountId: string | null;
  wisetackMerchantId: string | null;
  trustOverrides: TrustOverrides;
  createdAt: Timestamp;
}

/** Table `app_user` (Postgres reserves `user`). One row per login, any role. */
export interface User {
  id: Ulid;
  tenantId: Ulid;
  role: Role;
  name: string;
  phone: string;
  email: string | null;
  /** set only when role = customer */
  customerId: Ulid | null;
  createdAt: Timestamp;
}

/** Card on file: display data only, never a PAN. */
export interface PaymentMethodOnFile {
  brand: string;
  last4: string;
  stripePmId: string;
}

export interface BnplPreapproval {
  status: 'approved' | 'declined';
  approvedCents: Cents;
  decidedAt: Timestamp;
  wisetackRef: string;
}

export interface Customer {
  id: Ulid;
  tenantId: Ulid;
  name: string;
  phone: string;
  email: string | null;
  address: string;
  propertyNotes: string;
  stripeCustomerId: string | null;
  paymentMethodOnFile: PaymentMethodOnFile | null;
  bnplPreapproval: BnplPreapproval | null;
  flag: CustomerFlag;
  createdAt: Timestamp;
}

export interface ChecklistItem {
  label: string;
  done: boolean;
}

export interface Job {
  id: Ulid;
  tenantId: Ulid;
  customerId: Ulid;
  technicianId: Ulid | null;
  estimateId: Ulid | null;
  title: string;
  trade: string;
  status: JobStatus;
  date: CalendarDate | null;
  startAt: Timestamp | null;
  endAt: Timestamp | null;
  address: string;
  notes: string;
  checklist: ChecklistItem[];
  lineItems: LineItem[];
  photoKeys: string[];
  createdAt: Timestamp;
  updatedAt: Timestamp;
}

export interface Estimate {
  id: Ulid;
  tenantId: Ulid;
  customerId: Ulid;
  jobId: Ulid | null;
  invoiceId: Ulid | null;
  title: string;
  trade: string;
  lineItems: LineItem[];
  notes: string;
  totalCents: Cents;
  status: EstimateStatus;
  financingShown: boolean;
  sentAt: Timestamp | null;
  decidedAt: Timestamp | null;
  createdAt: Timestamp;
}

export interface InvoiceReminder {
  method: 'sms' | 'email' | 'call';
  sentAt: Timestamp;
}

export interface Invoice {
  id: Ulid;
  tenantId: Ulid;
  customerId: Ulid;
  jobId: Ulid | null;
  estimateId: Ulid | null;
  title: string;
  lineItems: LineItem[];
  amountCents: Cents;
  status: InvoiceStatus;
  issuedOn: CalendarDate | null;
  dueOn: CalendarDate | null;
  paidVia: PaymentMethod | null;
  paidAt: Timestamp | null;
  reminders: InvoiceReminder[];
  createdAt: Timestamp;
}

/** One rail attempt. The ledger event exists only once status = succeeded. */
export interface Payment {
  id: Ulid;
  tenantId: Ulid;
  invoiceId: Ulid;
  customerId: Ulid;
  method: PaymentMethod;
  amountCents: Cents;
  feeCents: Cents;
  status: PaymentStatus;
  rail: PaymentRail;
  /** PaymentIntent id / Wisetack loan id / check image key; unique per rail */
  railRef: string;
  ledgerEventId: Ulid | null;
  /** card/ach/financing = true; check/cash = false — feeds underwriting at half weight */
  verified: boolean;
  createdAt: Timestamp;
  settledAt: Timestamp | null;
}

export interface Payout {
  id: Ulid;
  tenantId: Ulid;
  technicianId: Ulid;
  amountCents: Cents;
  feeCents: Cents;
  feePaidBy: FeePayer;
  destination: PayoutDestination;
  speed: PayoutSpeed;
  status: PayoutStatus;
  stripeTransferId: string | null;
  ledgerEventId: Ulid | null;
  approvedBy: Ulid | null;
  createdAt: Timestamp;
  settledAt: Timestamp | null;
}

export interface FinancingAdvance {
  id: Ulid;
  tenantId: Ulid;
  status: AdvanceStatus;
  amountCents: Cents;
  feeCents: Cents;
  factorRate: number;
  remittanceRate: number;
  /** snapshot of `FinancingOffer.inputs` at offer time */
  inputs: Record<string, number>;
  reasons: string[];
  stripeCapitalRef: string | null;
  offeredAt: Timestamp;
  fundedAt: Timestamp | null;
  repaidAt: Timestamp | null;
  drawEventId: Ulid | null;
}

/** Row shape of `ledger_event` (postings live in `ledger_posting`). */
export interface LedgerEventRow {
  id: Ulid;
  tenantId: Ulid;
  kind: LedgerEventKind;
  at: Timestamp;
  amountCents: Cents;
  memo: string;
  method: PaymentMethod | null;
  refs: Record<string, string>;
  idempotencyKey: string;
  createdAt: Timestamp;
}

export interface LedgerPostingRow {
  id: Ulid;
  tenantId: Ulid;
  eventId: Ulid;
  account: string;
  deltaCents: Cents;
  seq: number;
}

/** The agent's Notice → Decide → Act record; persisted before any side effect. */
export interface ProposalRow {
  id: Ulid;
  tenantId: Ulid;
  event: DomainEvent;
  action: AgentAction;
  trust: TrustLevel;
  rationale: string;
  status: ProposalStatus;
  decidedBy: Ulid | null;
  executedAt: Timestamp | null;
  createdAt: Timestamp;
}

export type ActivityAction =
  | 'job_created' | 'job_assigned' | 'job_completed'
  | 'estimate_sent' | 'estimate_approved' | 'estimate_declined'
  | 'invoice_sent' | 'invoice_voided' | 'payment_received'
  | 'payout_requested' | 'payout_sent'
  | 'financing_offered' | 'financing_drawn'
  | 'agent_acted' | 'agent_approved';

export type ActivityEntityType = 'job' | 'estimate' | 'invoice' | 'payment' | 'payout' | 'advance' | 'customer' | 'proposal';

export interface ActivityLog {
  id: Ulid;
  tenantId: Ulid;
  actorId: Ulid;
  actorRole: Role | 'system';
  action: ActivityAction;
  entityType: ActivityEntityType;
  entityId: Ulid;
  description: string;
  proposalId: Ulid | null;
  createdAt: Timestamp;
}

/** Transactional outbox row: written with the domain change, drained by agent-worker. */
export interface DomainEventOutbox {
  id: Ulid;
  tenantId: Ulid;
  type: DomainEvent['type'];
  payload: DomainEvent;
  createdAt: Timestamp;
  publishedAt: Timestamp | null;
}

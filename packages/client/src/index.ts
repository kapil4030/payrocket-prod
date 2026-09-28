/**
 * @field-os/client — the app's only way to talk to the backend.
 *
 * Writes go through ONE door: POST /functions/v1/commands/<name> (see
 * supabase/functions/commands/index.ts). Reads go through PostgREST + RLS
 * (/rest/v1), mostly against the 0003 views. Every command's input and result
 * type is imported FROM THE SERVER'S OWN CONTRACT MAP (type-only, erased at
 * runtime), so a backend change that breaks the app fails `tsc`, not a demo.
 *
 * Zero dependencies; runs anywhere `fetch` exists (React Native, browser,
 * Node 18+). Inject `fetch` for tests.
 */

import type {
  CommandFailure,
  CommandInput,
  CommandName,
  CommandOk,
  CommandResult,
  SignupInput,
  SignupResult,
  InviteResult,
  AcceptResult,
  ShareKind,
  ShareLink,
} from '../../../supabase/functions/_shared/commands/contracts.ts';

export type {
  CommandContracts, CommandFailure, CommandInput, CommandName, CommandOk, CommandResult,
  // Domain shapes the app renders:
  CustomerRow, LeadRow, EstimateRow, JobRow, CrewRow, InvoiceRow, SettingsRow,
  ConvertLeadResult, ApproveEstimateResult, LineItemIn, SlotIn, ProposalRow, MeResult,
  SignupInput, SignupResult, InviteResult, AcceptResult, ShareKind, ShareLink,
  PlanWeekInput, PlanWeekResult, PlannedMove, ApplyPlanInput, ApplyPlanResult,
  ChecklistItem, UpdateJobDetailsInput, TightenTrustInput, TrustDialRow,
  BusinessPulse,
  JobCostingResult, ExportJournalResult,
} from '../../../supabase/functions/_shared/commands/contracts.ts';

/** A fresh idempotency key: crypto.randomUUID where the runtime has it
 * (browsers, Node 18+, modern Hermes), a time+random fallback elsewhere.
 * Exported so a caller that needs to know the key BEFORE the call resolves
 * (the offline queue, apps/mobile/src/lib/offline-queue.ts: mint the key,
 * try the command, and if it fails for lack of a network, enqueue under
 * that same key — replaying it later reuses it rather than minting a new
 * one, so a request that actually reached the server before the client
 * gave up is a replay, not a second execution — docs/19 #16). */
export function newIdempotencyKey(): string {
  const c = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  if (c?.randomUUID) return c.randomUUID();
  return `ik-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}-${Math.random().toString(36).slice(2, 12)}`;
}

/** A command refusal (4xx) or transport failure, with everything the UI needs to react. */
export class FieldOSError extends Error {
  /** CommandError code (`forbidden`, `lead_only`, `not_found`, …) or a transport code (`http_500`, `bad_response`). */
  code: string;
  status: number;
  constructor(code: string, status: number, message: string) {
    super(message);
    this.name = 'FieldOSError';
    this.code = code;
    this.status = status;
  }
}

export interface FieldOSClientOptions {
  /** Supabase project URL, e.g. http://127.0.0.1:54321 or https://xyz.supabase.co */
  url: string;
  /** The caller's JWT (Supabase auth session token; a dev token locally). */
  token: string;
  /** Project anon key — PostgREST requires it as `apikey` alongside the JWT. */
  anonKey?: string;
  /** Base URL for customer share links (the app's own /s/ page). */
  shareBase?: string;
  /** Injected for tests; defaults to global fetch. */
  fetch?: typeof fetch;
}

type Fetch = typeof fetch;

export class FieldOSClient {
  private readonly base: string;
  private readonly token: string;
  private readonly anonKey: string;
  private readonly shareBase?: string;
  private readonly doFetch: Fetch;

  constructor(opts: FieldOSClientOptions) {
    this.base = opts.url.replace(/\/+$/, '');
    this.token = opts.token;
    this.anonKey = opts.anonKey ?? '';
    this.shareBase = opts.shareBase;
    this.doFetch = opts.fetch ?? fetch;
  }

  // ------------------------------------------------------------- commands

  /** POST one command through the door. Resolves to the command's typed result; throws FieldOSError on refusal. */
  private postCommand(name: string, input: unknown, idemKey: string): Promise<Response> {
    return this.doFetch(`${this.base}/functions/v1/commands/${name}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${this.token}`, 'idempotency-key': idemKey },
      body: JSON.stringify(input ?? {}),
    });
  }

  /** `idemKey`: normally omitted (a fresh one is minted per call). Pass one
   * explicitly to REPLAY a specific earlier attempt under its original key —
   * the offline queue's only use of this parameter — so a request that
   * actually landed before the client saw the failure is a replay, not a
   * second execution. */
  async command<N extends CommandName>(name: N, input: CommandInput<N>, idemKey: string = newIdempotencyKey()): Promise<CommandResult<N>> {
    // One key per logical command, reused across retries: the server claims it
    // inside the command's transaction (migration 0007), so a retry after an
    // ambiguous network failure replays the committed result instead of
    // executing twice. Double-taps collapse the same way.
    let res: Response;
    try {
      res = await this.postCommand(name, input, idemKey);
    } catch (e) {
      // The request may have committed before the transport died — retry once
      // with the SAME key; the server makes it exact-once either way.
      try {
        res = await this.postCommand(name, input, idemKey);
      } catch {
        throw new FieldOSError('network', 0, e instanceof Error ? e.message : 'network error');
      }
    }
    let body: unknown;
    try {
      body = await res.json();
    } catch {
      throw new FieldOSError('bad_response', res.status, `commands/${name}: non-JSON response`);
    }
    if (!res.ok) {
      const f = body as CommandFailure;
      throw new FieldOSError(f.code ?? `http_${res.status}`, res.status, f.error ?? `commands/${name} failed`);
    }
    return (body as CommandOk<N>).result;
  }

  /** The one pre-identity command: a fresh login creates its business. */
  async signup(input: SignupInput): Promise<SignupResult> {
    return this.command('tenant.signup' as never, input as never) as Promise<SignupResult>;
  }

  /** Mint an invite code for a teammate with no login yet (owner/dispatcher). */
  async invite(userId: string): Promise<InviteResult> {
    return this.command('user.invite' as never, { userId } as never) as Promise<InviteResult>;
  }

  /** A fresh login redeems an invite code and becomes the invited teammate. */
  async acceptInvite(code: string): Promise<AcceptResult> {
    return this.command('user.acceptInvite' as never, { code } as never) as Promise<AcceptResult>;
  }

  /** Mint the customer-facing link for a quote or invoice. The page customers
   * open is the app's own /s/[code] screen (Supabase's shared domain refuses
   * to render HTML); shareBase overrides where links point. */
  async shareLink(kind: ShareKind, id: string): Promise<ShareLink & { url: string }> {
    const out = (await this.command('share.link' as never, { kind, id } as never)) as ShareLink;
    const base = this.shareBase ?? `${this.base}/functions/v1/share/`;
    return { ...out, url: `${base}${out.code}` };
  }

  // ------------------------------------------------------------- reads

  /**
   * Read rows through PostgREST (RLS applies; views from 0003 are the usual
   * targets). `query` is appended verbatim: `select('lead_inbox')`,
   * `select('job_with_assignees', 'date=gte.2026-09-01&order=date')`.
   */
  async select<T = Record<string, unknown>>(relation: string, query = ''): Promise<T[]> {
    const url = `${this.base}/rest/v1/${relation}${query ? `?${query}` : ''}`;
    let res: Response;
    try {
      res = await this.doFetch(url, {
        headers: { authorization: `Bearer ${this.token}`, apikey: this.anonKey, accept: 'application/json' },
      });
    } catch (e) {
      throw new FieldOSError('network', 0, e instanceof Error ? e.message : 'network error');
    }
    if (!res.ok) throw new FieldOSError(`http_${res.status}`, res.status, `select ${relation}: HTTP ${res.status}`);
    return (await res.json()) as T[];
  }
}

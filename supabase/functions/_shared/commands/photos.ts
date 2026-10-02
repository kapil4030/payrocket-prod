// Job photos (docs/19 #3) — before/after proof-of-work, and the customer-safe
// subset surfaced on the after-visit summary (share.ts's loadVisit). Storage
// itself is injected via ctx.storage (storage.ts, mirrors vendor.ts's Stripe
// pattern) so this file — and its tests — never touch the network or the
// storage.* schema; PGlite only ever sees the plain job_photo table (0020).
//
// Two commands cover the upload: requestUpload signs a URL the phone PUTs
// bytes to directly (no photo bytes ever pass through this layer); attach
// records it only once the upload has actually happened, so a dropped
// upload never leaves an orphan DB row.

import { newId } from '@field-os/types';

import { CommandError, logActivity, requireOnJob, requireRole } from './context.ts';
import type { CommandCtx } from './context.ts';

export interface JobPhotoRow {
  id: string;
  jobId: string;
  path: string;
  url: string;
  caption: string | null;
  customerVisible: boolean;
  createdBy: string;
  createdAt: string;
}

async function requireJob(ctx: CommandCtx, jobId: string): Promise<void> {
  const { rows } = await ctx.db.query<{ id: string }>(
    `select id from job where tenant_id = $1 and id = $2`,
    [ctx.tenantId, jobId],
  );
  if (rows.length === 0) throw new CommandError('not_found', 'job not found');
}

function extFor(contentType: string): string {
  if (contentType === 'image/png') return 'png';
  if (contentType === 'image/webp') return 'webp';
  return 'jpg';
}

/** The bucket is private (docs/21 PH1): every read URL is signed and
 * short-lived, minted fresh per command call. TTL lives in storage.ts. */
const READ_TTL_SEC = 3600;

function toRow(row: { id: string; job_id: string; storage_path: string; caption: string | null; customer_visible: boolean; created_by: string; created_at: string }, url: string): JobPhotoRow {
  return {
    id: row.id, jobId: row.job_id, path: row.storage_path, url,
    caption: row.caption, customerVisible: row.customer_visible,
    createdBy: row.created_by, createdAt: row.created_at,
  };
}

async function signOne(ctx: CommandCtx, path: string): Promise<string> {
  const urls = await ctx.storage?.signReadUrls?.([path], READ_TTL_SEC).catch(() => ({}) as Record<string, string>);
  return urls?.[path] ?? '';
}

export interface RequestPhotoUploadInput { jobId: string; contentType: string }
export interface RequestPhotoUploadResult { path: string; uploadUrl: string }

/** Step 1 of 2 — see file header. */
export async function requestPhotoUpload(ctx: CommandCtx, input: RequestPhotoUploadInput): Promise<RequestPhotoUploadResult> {
  requireRole(ctx, ['owner', 'dispatcher', 'technician']);
  await requireJob(ctx, input.jobId);
  await requireOnJob(ctx, input.jobId);
  if (!ctx.storage?.signUpload) throw new CommandError('storage_unavailable', "photo storage isn't switched on yet");
  const path = `${ctx.tenantId}/${input.jobId}/${newId()}.${extFor(input.contentType)}`;
  let uploadUrl: string;
  try {
    ({ uploadUrl } = await ctx.storage.signUpload(path));
  } catch {
    // O24: storage configured but not answering — refuse honestly, don't 500.
    throw new CommandError('storage_unavailable', "photo storage isn't answering right now — try again in a minute");
  }
  return { path, uploadUrl };
}

const PHOTO_FILE_RE = /^[0-9A-HJKMNP-TV-Z]{26}\.(jpg|png|webp|heic)$/;

export interface AttachPhotoInput { jobId: string; path: string; caption?: string; customerVisible?: boolean }

/** Step 2 of 2 — see file header. Techs may attach photos but not mark them
 * customer-visible on the way in; owner/dispatcher decide what a customer
 * sees (docs/17 P0-3: crew notes never leave the shop) via setVisibility. */
export async function attachPhoto(ctx: CommandCtx, input: AttachPhotoInput): Promise<JobPhotoRow> {
  requireRole(ctx, ['owner', 'dispatcher', 'technician']);
  await requireJob(ctx, input.jobId);
  await requireOnJob(ctx, input.jobId);
  // exactly the shape requestPhotoUpload mints — `${tenant}/${job}/<ULID>.<ext>` — never a prefix match: a path
  // like `T/J/../../T2/J2/x.jpg` passed startsWith and fetch() collapses the dots, so photo.remove deleted
  // someone else's photo with the service key (security review r5, M2)
  if (input.path !== `${ctx.tenantId}/${input.jobId}/${input.path.split('/').pop()}` || !PHOTO_FILE_RE.test(input.path.split('/').pop() ?? '')) {
    throw new CommandError('invalid_path', 'photo path does not belong to this job');
  }
  const customerVisible = ctx.actorRole === 'technician' ? false : Boolean(input.customerVisible);
  const id = newId();
  const caption = input.caption?.trim() || null;
  await ctx.db.query(
    `insert into job_photo (tenant_id, id, job_id, storage_path, caption, customer_visible, created_by)
     values ($1, $2, $3, $4, $5, $6, $7)`,
    [ctx.tenantId, id, input.jobId, input.path, caption, customerVisible, ctx.actorId],
  );
  await logActivity(ctx, 'job_photo_added', 'job', input.jobId, customerVisible ? 'added a photo (visible to customer)' : 'added a photo');
  return toRow({ id, job_id: input.jobId, storage_path: input.path, caption, customer_visible: customerVisible, created_by: ctx.actorId, created_at: ctx.now() }, await signOne(ctx, input.path));
}

export interface ListPhotosInput { jobId: string }

/** The job screen's photo grid: rows plus freshly signed read URLs (the
 * private bucket means the app can no longer compose URLs itself). */
export async function listPhotos(ctx: CommandCtx, input: ListPhotosInput): Promise<JobPhotoRow[]> {
  requireRole(ctx, ['owner', 'dispatcher', 'technician']);
  await requireJob(ctx, input.jobId);
  await requireOnJob(ctx, input.jobId);
  const { rows } = await ctx.db.query<{ id: string; job_id: string; storage_path: string; caption: string | null; customer_visible: boolean; created_by: string; created_at: string }>(
    `select id, job_id, storage_path, caption, customer_visible, created_by, created_at::text as created_at
     from job_photo where tenant_id = $1 and job_id = $2 order by created_at desc`,
    [ctx.tenantId, input.jobId],
  );
  const urls = rows.length === 0 ? {} : await ctx.storage?.signReadUrls?.(rows.map((r) => r.storage_path), READ_TTL_SEC).catch(() => ({}) as Record<string, string>) ?? {};
  return rows.map((r) => toRow(r, urls[r.storage_path] ?? ''));
}

export interface SetPhotoVisibilityInput { photoId: string; customerVisible: boolean }

/** Show-to-customer is an owner/dispatcher call — same trust boundary as any
 * other customer-facing content. */
export async function setPhotoVisibility(ctx: CommandCtx, input: SetPhotoVisibilityInput): Promise<JobPhotoRow> {
  requireRole(ctx, ['owner', 'dispatcher']);
  const { rows } = await ctx.db.query<{ id: string; job_id: string; storage_path: string; caption: string | null; created_by: string; created_at: string }>(
    `update job_photo set customer_visible = $3 where tenant_id = $1 and id = $2
     returning id, job_id, storage_path, caption, created_by, created_at::text`,
    [ctx.tenantId, input.photoId, input.customerVisible],
  );
  if (rows.length === 0) throw new CommandError('not_found', 'photo not found');
  return toRow({ ...rows[0], customer_visible: input.customerVisible }, await signOne(ctx, rows[0].storage_path));
}

export interface RemovePhotoInput { photoId: string }

export async function removePhoto(ctx: CommandCtx, input: RemovePhotoInput): Promise<{ id: string }> {
  requireRole(ctx, ['owner', 'dispatcher', 'technician']);
  const { rows } = await ctx.db.query<{ job_id: string; storage_path: string; created_by: string }>(
    `select job_id, storage_path, created_by from job_photo where tenant_id = $1 and id = $2`,
    [ctx.tenantId, input.photoId],
  );
  if (rows.length === 0) throw new CommandError('not_found', 'photo not found');
  const r = rows[0];
  if (ctx.actorRole === 'technician' && r.created_by !== ctx.actorId) {
    throw new CommandError('forbidden', 'technicians may only remove their own photos');
  }
  await ctx.db.query(`delete from job_photo where tenant_id = $1 and id = $2`, [ctx.tenantId, input.photoId]);
  // Best-effort: the DB row is the source of truth for what the app shows;
  // a storage failure here must not resurrect a row the user just deleted.
  await ctx.storage?.remove?.(r.storage_path).catch(() => undefined);
  await logActivity(ctx, 'job_photo_removed', 'job', r.job_id, 'removed a photo');
  return { id: input.photoId };
}

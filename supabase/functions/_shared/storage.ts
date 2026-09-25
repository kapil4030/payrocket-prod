// Supabase Storage, built from env by the TRANSPORT and injected into
// CommandCtx.storage — same pattern as vendor.ts's Stripe calls: the command
// layer stays pure and PGlite-testable, and nothing here ever touches the
// storage.* schema in SQL (job_photo, 0020, is an ordinary Postgres table).
//
// The bucket is PUBLIC-READ (docs/19 #3): paths are opaque ids minted
// server-side, and a customer-safe photo shown from a /s /p share link
// carries the same trust level the share code itself already does — no
// per-view signing needed. Writing into it is never open: only a
// service-role-signed PUT (signUpload) may create an object.

import type { CommandCtx } from './commands/context.ts';

export const JOB_PHOTOS_BUCKET = 'job-photos';

export function storageFromEnv(env: (k: string) => string | undefined, fetchImpl: typeof fetch = fetch): CommandCtx['storage'] {
  const url = env('SUPABASE_URL');
  const key = env('SUPABASE_SERVICE_ROLE_KEY');
  if (!url || !key) return undefined;
  const base = `${url.replace(/\/$/, '')}/storage/v1`;
  const auth = { authorization: `Bearer ${key}`, apikey: key };

  // Idempotent on purpose: called before every upload rather than once at
  // deploy time, so a fresh project (or a bucket deleted by hand) heals
  // itself on the next photo instead of refusing forever.
  async function ensureBucket(): Promise<void> {
    const res = await fetchImpl(`${base}/bucket`, {
      method: 'POST',
      headers: { ...auth, 'content-type': 'application/json' },
      body: JSON.stringify({ id: JOB_PHOTOS_BUCKET, name: JOB_PHOTOS_BUCKET, public: true, file_size_limit: '15MB' }),
    });
    if (res.ok) return;
    const body = await res.text().catch(() => '');
    if (res.status === 409 || /duplicate|already exists/i.test(body)) return;
    throw new Error(`storage bucket: ${res.status} ${body}`);
  }

  return {
    signUpload: async (path: string) => {
      await ensureBucket();
      const res = await fetchImpl(`${base}/object/upload/sign/${JOB_PHOTOS_BUCKET}/${path}`, {
        method: 'POST',
        headers: { ...auth, 'content-type': 'application/json' },
        body: JSON.stringify({}),
      });
      const body = await res.json().catch(() => ({}) as Record<string, unknown>);
      const signedUrl = typeof body?.url === 'string' ? body.url : undefined;
      if (!res.ok || !signedUrl) throw new Error(`storage sign upload: ${(body as { message?: string })?.message ?? res.status}`);
      return { uploadUrl: `${base}${signedUrl}` };
    },
    publicUrl: (path: string) => `${base}/object/public/${JOB_PHOTOS_BUCKET}/${path}`,
    remove: async (path: string) => {
      const res = await fetchImpl(`${base}/object/${JOB_PHOTOS_BUCKET}/${path}`, { method: 'DELETE', headers: auth });
      if (res.ok || res.status === 404) return;
      const body = await res.text().catch(() => '');
      throw new Error(`storage remove: ${res.status} ${body}`);
    },
  };
}

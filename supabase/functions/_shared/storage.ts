// Supabase Storage, built from env by the TRANSPORT and injected into
// CommandCtx.storage — same pattern as vendor.ts's Stripe calls: the command
// layer stays pure and PGlite-testable, and nothing here ever touches the
// storage.* schema in SQL (job_photo, 0020, is an ordinary Postgres table).
//
// The bucket is PRIVATE (docs/21 PH1): internal photos (alarm panels, gate
// codes) must not be readable forever by anyone who ever glimpses a URL.
// Reads go through short-lived signed URLs minted per page render — the app's
// photo list and the /s visit page both re-fetch, so a 1-hour TTL never
// strands a legitimate viewer. Uploads were never open: only a
// service-role-signed PUT (signUpload) may create an object, and the bucket
// accepts only image mime types (docs/21 PH2).

import type { CommandCtx } from './commands/context.ts';

/** Encode each segment so `..`, `?` or `#` in a stored path can never re-target a storage request (r5 M2). */
const encodePath = (p: string): string => p.split('/').map((seg) => (seg === '.' || seg === '..' ? '_' : encodeURIComponent(seg))).join('/');

export const JOB_PHOTOS_BUCKET = 'job-photos';

/** Signed read URLs live this long; every consumer re-signs per render. */
export const PHOTO_URL_TTL_SEC = 3600;

const BUCKET_CONFIG = {
  public: false,
  file_size_limit: '15MB',
  allowed_mime_types: ['image/jpeg', 'image/png', 'image/webp'],
};

export function storageFromEnv(env: (k: string) => string | undefined, fetchImpl: typeof fetch = fetch): CommandCtx['storage'] {
  const url = env('SUPABASE_URL');
  const key = env('SUPABASE_SERVICE_ROLE_KEY');
  if (!url || !key) return undefined;
  const base = `${url.replace(/\/$/, '')}/storage/v1`;
  const auth = { authorization: `Bearer ${key}`, apikey: key };

  // Idempotent on purpose: called before every upload rather than once at
  // deploy time, so a fresh project (or a bucket deleted by hand) heals
  // itself on the next photo instead of refusing forever. An EXISTING bucket
  // is PATCHed to the same config — that is what flipped the live bucket
  // from its original public-read shape to private + image-only (PH1/PH2).
  async function ensureBucket(): Promise<void> {
    const res = await fetchImpl(`${base}/bucket`, {
      method: 'POST',
      headers: { ...auth, 'content-type': 'application/json' },
      body: JSON.stringify({ id: JOB_PHOTOS_BUCKET, name: JOB_PHOTOS_BUCKET, ...BUCKET_CONFIG }),
    });
    if (res.ok) return;
    const body = await res.text().catch(() => '');
    if (res.status === 409 || /duplicate|already exists/i.test(body)) {
      const patch = await fetchImpl(`${base}/bucket/${JOB_PHOTOS_BUCKET}`, {
        method: 'PUT',
        headers: { ...auth, 'content-type': 'application/json' },
        body: JSON.stringify(BUCKET_CONFIG),
      });
      if (!patch.ok) throw new Error(`storage bucket update: ${patch.status} ${await patch.text().catch(() => '')}`);
      return;
    }
    throw new Error(`storage bucket: ${res.status} ${body}`);
  }

  return {
    signUpload: async (path: string) => {
      await ensureBucket();
      const res = await fetchImpl(`${base}/object/upload/sign/${JOB_PHOTOS_BUCKET}/${encodePath(path)}`, {
        method: 'POST',
        headers: { ...auth, 'content-type': 'application/json' },
        body: JSON.stringify({}),
      });
      const body = await res.json().catch(() => ({}) as Record<string, unknown>);
      const signedUrl = typeof body?.url === 'string' ? body.url : undefined;
      if (!res.ok || !signedUrl) throw new Error(`storage sign upload: ${(body as { message?: string })?.message ?? res.status}`);
      return { uploadUrl: `${base}${signedUrl}` };
    },
    signReadUrls: async (paths: string[], expiresInSec: number) => {
      if (paths.length === 0) return {};
      const res = await fetchImpl(`${base}/object/sign/${JOB_PHOTOS_BUCKET}`, {
        method: 'POST',
        headers: { ...auth, 'content-type': 'application/json' },
        body: JSON.stringify({ expiresIn: expiresInSec, paths }),
      });
      const body = await res.json().catch(() => null);
      if (!res.ok || !Array.isArray(body)) throw new Error(`storage sign read: ${res.status}`);
      const out: Record<string, string> = {};
      for (const item of body as { path?: string; signedURL?: string; error?: string | null }[]) {
        if (item.path && typeof item.signedURL === 'string' && !item.error) out[item.path] = `${base}${item.signedURL}`;
      }
      return out;
    },
    remove: async (path: string) => {
      const res = await fetchImpl(`${base}/object/${JOB_PHOTOS_BUCKET}/${encodePath(path)}`, { method: 'DELETE', headers: auth });
      if (res.ok || res.status === 404) return;
      const body = await res.text().catch(() => '');
      throw new Error(`storage remove: ${res.status} ${body}`);
    },
  };
}

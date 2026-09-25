/** Job photos live in a public-read Storage bucket (docs/19 #3, storage.ts's
 * server-side twin) — paths are opaque server-minted ids, so the URL is
 * deterministic and needs no signing round-trip to view. Kept as one small
 * helper so the bucket name lives in exactly one place on this side too. */
import { SUPABASE_URL } from './config';

export const JOB_PHOTOS_BUCKET = 'job-photos';

export function jobPhotoUrl(storagePath: string): string {
  return `${SUPABASE_URL}/storage/v1/object/public/${JOB_PHOTOS_BUCKET}/${storagePath}`;
}

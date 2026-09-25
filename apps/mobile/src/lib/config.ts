/** Backend endpoints. EXPO_PUBLIC_* vars are inlined at build time; the
 * defaults point at a local `supabase start` stack. */
export const SUPABASE_URL = process.env.EXPO_PUBLIC_SUPABASE_URL ?? 'http://127.0.0.1:54321';
export const SUPABASE_ANON_KEY = process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY ?? '';
export const SHARE_BASE_URL = process.env.EXPO_PUBLIC_SHARE_BASE_URL ?? undefined;
/** Cloudflare Turnstile site key for the public /site form (docs/18 #7). Unset = no widget
 * (the honeypot + server rate limits still apply). */
export const TURNSTILE_SITE_KEY = process.env.EXPO_PUBLIC_TURNSTILE_SITE_KEY ?? '';

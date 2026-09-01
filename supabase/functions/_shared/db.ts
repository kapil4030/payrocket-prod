// The service-role Postgres connection shared by every Edge Function. Service
// role bypasses RLS by design (ADR-3): only these functions write money, and
// they scope every statement by tenant_id explicitly. Never import this from a
// browser/authenticated path.
import postgres from 'postgres';

const url =
  Deno.env.get('SUPABASE_DB_URL') ??
  Deno.env.get('DATABASE_URL') ??
  '';

if (!url) {
  // Fail fast at cold start rather than mid-request.
  console.error('SUPABASE_DB_URL / DATABASE_URL is not set');
}

export const sql = postgres(url, { prepare: false, max: 3 });
export type Sql = typeof sql;
/** A transaction handle as passed to sql.begin(async (tx) => …). */
export type Tx = Parameters<Parameters<Sql['begin']>[0]>[0];

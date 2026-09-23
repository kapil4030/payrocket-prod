// The service-role Postgres connection shared by every Edge Function. Service
// role bypasses RLS by design (ADR-3): only these functions write money, and
// they scope every statement by tenant_id explicitly. Never import this from a
// browser/authenticated path.
import postgres from 'postgres';

// Prefer the TRANSACTION-MODE pooler (Supavisor :6543) when provisioned:
// under a burst, each isolate holding direct backend connections exhausted
// the free tier's slot budget ("remaining connection slots are reserved…",
// live e2e, Sep 23). Transaction pooling multiplexes thousands of clients
// over a few backends; prepare:false below is exactly what it requires.
const url =
  Deno.env.get('FIELD_OS_DB_POOL_URL') ??
  Deno.env.get('SUPABASE_DB_URL') ??
  Deno.env.get('DATABASE_URL') ??
  '';

if (!url) {
  // Fail fast at cold start rather than mid-request.
  console.error('FIELD_OS_DB_POOL_URL / SUPABASE_DB_URL is not set');
}

export const sql = postgres(url, { prepare: false, max: 2 });
export type Sql = typeof sql;
/** A transaction handle as passed to sql.begin(async (tx) => …). */
export type Tx = Parameters<Parameters<Sql['begin']>[0]>[0];

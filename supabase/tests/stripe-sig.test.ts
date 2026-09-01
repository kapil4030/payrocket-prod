/**
 * Contract tests for Stripe webhook signature verification
 * (supabase/functions/_shared/stripe-sig.ts). Runs in Node via
 * `node --experimental-strip-types --test`; no database, no Stripe SDK.
 *
 * These assert the trust boundary in front of the money handler: a genuine
 * delivery is accepted, and every forgery mode Stripe's scheme defends against
 * (tampered body, wrong secret, stale timestamp, missing/garbled header) is
 * rejected. The signing helper reproduces a real Stripe delivery's bytes, so
 * the accept case exercises the same HMAC the production endpoint computes.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import {
  computeStripeSignature,
  signStripePayload,
  verifyStripeSignature,
} from '../functions/_shared/stripe-sig.ts';

const SECRET = 'whsec_test_51H8kZ2eZvKYlo2C0000000000';
const NOW = 1_735_732_800; // fixed clock so tolerance checks are deterministic

// A minimal but realistic payment_intent.succeeded body — the raw bytes Stripe
// signs. Verification must run on these exact bytes, before any JSON.parse.
const FIXTURE_BODY = JSON.stringify({
  id: 'evt_1QabcRailFixture01',
  object: 'event',
  type: 'payment_intent.succeeded',
  data: { object: { id: 'pi_1QabcTestIntent01', amount: 14_500, currency: 'usd' } },
});

test('verifyStripeSignature: accepts a genuine delivery signed with the endpoint secret', async () => {
  const header = await signStripePayload(SECRET, FIXTURE_BODY, NOW);
  const res = await verifyStripeSignature(FIXTURE_BODY, header, SECRET, { nowSec: NOW });
  assert.equal(res.ok, true);
  assert.equal(res.timestamp, NOW);
});

test('verifyStripeSignature: rejects a tampered body (amount raised after signing)', async () => {
  const header = await signStripePayload(SECRET, FIXTURE_BODY, NOW);
  const tampered = FIXTURE_BODY.replace('14500', '145000');
  const res = await verifyStripeSignature(tampered, header, SECRET, { nowSec: NOW });
  assert.equal(res.ok, false);
  assert.equal(res.reason, 'no_match');
});

test('verifyStripeSignature: rejects a signature made with a different secret', async () => {
  const header = await signStripePayload('whsec_attacker_key', FIXTURE_BODY, NOW);
  const res = await verifyStripeSignature(FIXTURE_BODY, header, SECRET, { nowSec: NOW });
  assert.equal(res.ok, false);
  assert.equal(res.reason, 'no_match');
});

test('verifyStripeSignature: rejects a replayed-but-stale timestamp outside tolerance', async () => {
  const header = await signStripePayload(SECRET, FIXTURE_BODY, NOW - 3_600);
  const res = await verifyStripeSignature(FIXTURE_BODY, header, SECRET, { nowSec: NOW, toleranceSec: 300 });
  assert.equal(res.ok, false);
  assert.equal(res.reason, 'timestamp_out_of_tolerance');
});

test('verifyStripeSignature: accepts a recent timestamp inside tolerance', async () => {
  const header = await signStripePayload(SECRET, FIXTURE_BODY, NOW - 120);
  const res = await verifyStripeSignature(FIXTURE_BODY, header, SECRET, { nowSec: NOW, toleranceSec: 300 });
  assert.equal(res.ok, true);
});

test('verifyStripeSignature: accepts when any one of several v1 signatures matches (key rotation)', async () => {
  // Stripe sends one v1 per active secret during rotation; the endpoint holds one.
  const good = await computeStripeSignature(SECRET, `${NOW}.${FIXTURE_BODY}`);
  const other = await computeStripeSignature('whsec_rotated_out', `${NOW}.${FIXTURE_BODY}`);
  const header = `t=${NOW},v1=${other},v1=${good}`;
  const res = await verifyStripeSignature(FIXTURE_BODY, header, SECRET, { nowSec: NOW });
  assert.equal(res.ok, true);
});

test('verifyStripeSignature: tolerates unknown scheme keys (v0) in the header', async () => {
  const good = await computeStripeSignature(SECRET, `${NOW}.${FIXTURE_BODY}`);
  const header = `t=${NOW},v0=ignored_scheme,v1=${good}`;
  const res = await verifyStripeSignature(FIXTURE_BODY, header, SECRET, { nowSec: NOW });
  assert.equal(res.ok, true);
});

test('verifyStripeSignature: rejects a missing header', async () => {
  const res = await verifyStripeSignature(FIXTURE_BODY, null, SECRET, { nowSec: NOW });
  assert.equal(res.ok, false);
  assert.equal(res.reason, 'missing_header');
});

test('verifyStripeSignature: rejects a malformed header with no v1 part', async () => {
  const res = await verifyStripeSignature(FIXTURE_BODY, `t=${NOW}`, SECRET, { nowSec: NOW });
  assert.equal(res.ok, false);
  assert.equal(res.reason, 'malformed_header');
});

test('verifyStripeSignature: rejects a header whose signature is truncated (length mismatch)', async () => {
  const good = await computeStripeSignature(SECRET, `${NOW}.${FIXTURE_BODY}`);
  const header = `t=${NOW},v1=${good.slice(0, 32)}`;
  const res = await verifyStripeSignature(FIXTURE_BODY, header, SECRET, { nowSec: NOW });
  assert.equal(res.ok, false);
  assert.equal(res.reason, 'no_match');
});

test('signStripePayload / computeStripeSignature: signature is stable and 64 hex chars (SHA-256)', async () => {
  const a = await computeStripeSignature(SECRET, `${NOW}.${FIXTURE_BODY}`);
  const b = await computeStripeSignature(SECRET, `${NOW}.${FIXTURE_BODY}`);
  assert.equal(a, b);
  assert.match(a, /^[0-9a-f]{64}$/);
});

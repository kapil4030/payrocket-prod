/** O13 — quote follow-up: a sent quote with no answer after N days gets ONE drafted nudge.
 * Trust default draft (the sale is on the line; a person sends it); the owner's dial can only
 * tighten it; no phone → hand the owner a call-them note instead of a text that can't go. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decide, QUOTE_FOLLOWUP_DAYS } from '../src/index.ts';
import type { DomainEvent, PolicyContext } from '../src/index.ts';

const NOW = '2026-09-26T15:00:00Z';
const ctx = (extra: Partial<PolicyContext> = {}): PolicyContext => ({ now: NOW, ...extra });
const stale = (over: Partial<Extract<DomainEvent, { type: 'estimate.stale' }>> = {}): DomainEvent => ({
  type: 'estimate.stale', at: NOW, estimateId: 'e1', customerId: 'c1', title: 'Furnace replacement',
  totalCents: 489_000, daysSinceSent: QUOTE_FOLLOWUP_DAYS, customerName: 'Pallavi Singhal', phone: '+12125550001',
  businessName: 'Acme HVAC', ...over,
});

test('default N is 3 days', () => assert.equal(QUOTE_FOLLOWUP_DAYS, 3));

test('stale quote → one drafted nudge with the {link} placeholder, never auto', () => {
  const ps = decide(stale(), ctx());
  assert.equal(ps.length, 1);
  const p = ps[0];
  assert.equal(p.trust, 'draft');
  assert.equal(p.action.kind, 'send_quote_followup');
  if (p.action.kind !== 'send_quote_followup') return;
  assert.equal(p.action.estimateId, 'e1');
  assert.equal(p.action.phone, '+12125550001');
  assert.match(p.action.text, /^Hi Pallavi/);
  assert.match(p.action.text, /Furnace replacement/);
  assert.match(p.action.text, /\{link\}/);
  assert.match(p.rationale, /3 days/);
});

test('the dial tightens (human) but can never loosen it to auto', () => {
  assert.equal(decide(stale(), ctx({ trustOverrides: { send_quote_followup: 'human' } }))[0].trust, 'human');
  assert.equal(decide(stale(), ctx({ trustOverrides: { send_quote_followup: 'auto' } }))[0].trust, 'draft');
});

test('no phone on file → the owner gets a call-them note (human), not an undeliverable text', () => {
  const [p] = decide(stale({ phone: null }), ctx());
  assert.equal(p.action.kind, 'notify_owner');
  assert.equal(p.trust, 'human');
});

test('not stale yet (before day N) → nothing', () => {
  assert.equal(decide(stale({ daysSinceSent: QUOTE_FOLLOWUP_DAYS - 1 }), ctx()).length, 0);
});

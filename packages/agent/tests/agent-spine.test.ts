import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decide } from '../src/index.ts';
import type { PolicyContext } from '../src/index.ts';

const NOW = '2026-09-01T10:00:00';
const ctx = (extra: Partial<PolicyContext> = {}): PolicyContext => ({ now: NOW, ...extra });

test('lead.created → owner notified automatically, with a rationale', () => {
  const ps = decide({ type: 'lead.created', at: NOW, leadId: 'l1', source: 'text', trade: 'HVAC', name: 'Derek Nguyen', message: '', phone: null }, ctx());
  assert.equal(ps.length, 1);
  assert.equal(ps[0].action.kind, 'notify_owner');
  assert.equal(ps[0].trust, 'auto');
  assert.ok(ps[0].rationale.length > 0);
  assert.match((ps[0].action as { title: string }).title, /Derek Nguyen/);
});

test('estimate.approved with a scheduling suggestion → DRAFT assignment, never auto', () => {
  const ps = decide(
    { type: 'estimate.approved', at: NOW, estimateId: 'e1', jobId: 'j1', customerId: 'c1', totalCents: 340000 },
    ctx({ suggestTechnician: () => ({ technicianId: 't1', technicianName: 'Marcus', reason: 'closest HVAC tech, free at 10' }) }),
  );
  assert.equal(ps.length, 1);
  assert.equal(ps[0].action.kind, 'assign_job');
  assert.equal(ps[0].trust, 'draft');
  assert.match(ps[0].rationale, /\$3,400\.00/);
});

test('estimate.approved with no candidate → a person decides', () => {
  const ps = decide({ type: 'estimate.approved', at: NOW, estimateId: 'e1', jobId: 'j1', customerId: 'c1', totalCents: 50000 }, ctx());
  assert.equal(ps[0].action.kind, 'notify_owner');
  assert.equal(ps[0].trust, 'human');
});

test("the owner's dial can only tighten the new policies, never loosen them", () => {
  const tightened = decide(
    { type: 'lead.created', at: NOW, leadId: 'l1', source: 'email', trade: '', name: 'X', message: '', phone: null },
    ctx({ trustOverrides: { notify_owner: 'human' } }),
  );
  assert.equal(tightened[0].trust, 'human'); // auto → human is allowed
});

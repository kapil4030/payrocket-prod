import { test } from 'node:test';
import assert from 'node:assert/strict';
import { newId, isUlid } from '../src/index.ts';
import type { Invoice, Payment, ProposalRow } from '../src/index.ts';

test('newId produces 26-char Crockford ULIDs that sort by time', () => {
  const a = newId(1_000_000);
  const b = newId(2_000_000);
  assert.ok(isUlid(a) && isUlid(b));
  assert.ok(a < b, 'later timestamp sorts later');
  assert.equal(new Set(Array.from({ length: 200 }, () => newId())).size, 200);
  assert.equal(isUlid('not-an-id'), false);
});

test('money fields are cents, ids are ULIDs (shape check)', () => {
  const inv: Invoice = {
    id: newId(), tenantId: newId(), customerId: newId(), jobId: null, estimateId: null,
    title: 'Blower motor', lineItems: [{ description: 'Motor', qty: 1, unitCents: 34_000 }],
    amountCents: 34_000, status: 'sent', issuedOn: '2026-09-01', dueOn: '2026-09-15',
    paidVia: null, paidAt: null, reminders: [], createdAt: new Date().toISOString(),
  };
  const pay: Payment = {
    id: newId(), tenantId: inv.tenantId, invoiceId: inv.id, customerId: inv.customerId, method: 'card',
    amountCents: inv.amountCents, feeCents: 1_016, status: 'succeeded', rail: 'stripe', railRef: 'pi_1',
    ledgerEventId: newId(), verified: true, createdAt: inv.createdAt, settledAt: inv.createdAt,
  };
  const prop: ProposalRow = {
    id: newId(), tenantId: inv.tenantId,
    event: { type: 'invoice.paid', at: inv.createdAt, invoiceId: inv.id, customerId: inv.customerId, amount: 340, method: 'card', customerName: 'Jane Doe', phone: '+15550100', reviewLink: '', title: 'Water heater' },
    action: { kind: 'notify_owner', title: 'Paid', body: 'Invoice paid' },
    trust: 'auto', rationale: 'informational', status: 'executed', decidedBy: null, executedAt: inv.createdAt, createdAt: inv.createdAt,
  };
  assert.equal(Number.isInteger(inv.amountCents) && Number.isInteger(pay.feeCents), true);
  assert.ok(isUlid(prop.id));
});

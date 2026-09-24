import { test } from 'node:test';
import assert from 'node:assert/strict';
import { customerStatus } from '../src/lib/customer-status.ts';

test('customer pages speak from the customer seat', () => {
  assert.equal(customerStatus('invoice', 'sent'), 'To pay');
  assert.equal(customerStatus('invoice', 'void'), 'Cancelled');
  assert.equal(customerStatus('estimate', 'sent'), 'Needs your OK');
  assert.equal(customerStatus('job_change', 'pending'), 'Needs your OK');
  assert.equal(customerStatus('estimate', 'approved'), 'Approved');
  assert.equal(customerStatus('visit', 'done'), 'done');
});

test('portal added-work rows arrive as "needs your OK" and read in sentence case', () => {
  assert.equal(customerStatus('job_change', 'needs your OK'), 'Needs your OK');
});

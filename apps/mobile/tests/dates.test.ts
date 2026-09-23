import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fmtDay } from '../src/lib/dates.ts';

test('friendly day: no ISO dates in front of customers', () => {
  const now = new Date('2026-09-23T12:00:00');
  assert.equal(fmtDay('2026-10-07', now), 'Oct 7');
  assert.equal(fmtDay('2027-01-02', now), 'Jan 2, 2027');
  assert.equal(fmtDay('2026-10-07T23:30:00Z', now), 'Oct 7');
  assert.equal(fmtDay('', now), '');
  assert.equal(fmtDay(null, now), '');
  assert.equal(fmtDay('soon', now), 'soon');
});

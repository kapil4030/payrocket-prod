import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fmtDay, fmtVisitWhen } from '../src/lib/dates.ts';

test('friendly day: no ISO dates in front of customers', () => {
  const now = new Date('2026-09-23T12:00:00');
  assert.equal(fmtDay('2026-10-07', now), 'Oct 7');
  assert.equal(fmtDay('2027-01-02', now), 'Jan 2, 2027');
  assert.equal(fmtDay('2026-10-07T23:30:00Z', now), 'Oct 7');
  assert.equal(fmtDay('', now), '');
  assert.equal(fmtDay(null, now), '');
  assert.equal(fmtDay('soon', now), 'soon');
});

test('fmtVisitWhen: day + window, shared meridiem, unscheduled', () => {
  assert.equal(fmtVisitWhen('2026-09-03T16:00:00Z', '2026-09-03T18:00:00Z', 'UTC'), 'Thu, Sep 3 · 4:00–6:00 PM');
  assert.equal(fmtVisitWhen('2026-09-03T11:00:00Z', '2026-09-03T13:00:00Z', 'UTC'), 'Thu, Sep 3 · 11:00 AM–1:00 PM');
  assert.equal(fmtVisitWhen('2026-09-03T16:00:00Z', null, 'UTC'), 'Thu, Sep 3 · 4:00 PM');
  assert.equal(fmtVisitWhen(null), 'Time to be confirmed');
  assert.equal(fmtVisitWhen('garbage'), 'Time to be confirmed');
});

/** fmtCents/parseCents — display and input only, never arithmetic (rule 3).
 * Parsing a typed price into cents is exact-by-construction here; anything
 * ambiguous returns null so a bad string can never become a wrong charge. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fmtCents, parseCents } from '../src/lib/money.ts';

test('fmtCents renders server cents for the eye', () => {
  assert.equal(fmtCents(31500), '$315.00');
  assert.equal(fmtCents('135500'), '$1,355.00');
  assert.equal(fmtCents(5), '$0.05');
  assert.equal(fmtCents(0), '$0.00');
  assert.equal(fmtCents(null), '$0.00');
});

test('parseCents accepts real prices exactly', () => {
  assert.equal(parseCents('89'), 8900);
  assert.equal(parseCents('89.5'), 8950);
  assert.equal(parseCents('89.50'), 8950);
  assert.equal(parseCents('$1,250.00'), 125000);
  assert.equal(parseCents(' 12.34 '), 1234);
  assert.equal(parseCents('0.01'), 1);
});

test('parseCents refuses anything ambiguous', () => {
  assert.equal(parseCents(''), null);
  assert.equal(parseCents('abc'), null);
  assert.equal(parseCents('12.345'), null); // sub-cent
  assert.equal(parseCents('-5'), null); // negative prices are not a thing here
  assert.equal(parseCents('12.'), null);
  assert.equal(parseCents('1e3'), null);
});

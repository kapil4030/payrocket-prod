import { test } from 'node:test';
import assert from 'node:assert/strict';
import { initials, isMine, threadHref } from '../src/components/messages-shared.ts';

test('thread links carry exactly one key, url-encoded', () => {
  assert.equal(threadHref({ customerId: 'c 1' }), '/thread?customerId=c%201');
  assert.equal(threadHref({ techUserId: 'u1' }), '/thread?techUserId=u1');
  assert.equal(threadHref({ customerId: 'c1', techUserId: 'u1' }), '/thread?customerId=c1');
});

test("directions are stored from the office's seat — a tech's own words are 'in'", () => {
  assert.equal(isMine('out', false), true);  // staff sent it
  assert.equal(isMine('in', false), false);  // customer / tech wrote to the office
  assert.equal(isMine('in', true), true);    // the tech wrote to the office
  assert.equal(isMine('out', true), false);  // the office wrote to the tech
});

test('initials', () => {
  assert.equal(initials('dana  nightly'), 'DN');
  assert.equal(initials('Marcus'), 'M');
  assert.equal(initials(''), '?');
});

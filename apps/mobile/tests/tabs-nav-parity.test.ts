/**
 * Phone tab bar vs. desktop sidebar parity (docs/19 #2: "Desktop sidebar is
 * simplified (Home/Agent/Inbox/...); the bottom tabs still show the old
 * world incl. Leads"). tabs-nav-data.ts drives (tabs)/_layout.tsx directly
 * off sidebar-nav-data's PRIMARY_STAFF/PRIMARY_TECH, so this pins that the
 * two literally cannot drift apart, and that every tab name resolves to a
 * real (tabs)/*.tsx file on disk (no route file gets renamed/removed
 * without this failing).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { PRIMARY_STAFF, PRIMARY_TECH } from '../src/components/sidebar-nav-data.ts';
import { TAB_HIDDEN_ALWAYS, TAB_STAFF, TAB_TECH, toTabName } from '../src/components/tabs-nav-data.ts';

const TABS_DIR = fileURLToPath(new URL('../src/app/(tabs)/', import.meta.url));

test('the phone tab bar is exactly the sidebar primary list, in order, for both roles', () => {
  assert.deepEqual(TAB_STAFF, PRIMARY_STAFF);
  assert.deepEqual(TAB_TECH, PRIMARY_TECH);
});

test('toTabName strips the leading slash', () => {
  assert.equal(toTabName('/time-off'), 'time-off');
  assert.equal(toTabName('/home'), 'home');
});

test('every primary tab name resolves to a real (tabs)/*.tsx file', () => {
  for (const item of [...TAB_STAFF, ...TAB_TECH]) {
    const file = `${TABS_DIR}${toTabName(item.path)}.tsx`;
    assert.ok(existsSync(file), `${item.label} (${item.path}) has no matching file: ${file}`);
  }
});

test('always-hidden tab names (leads, jobs) also resolve to real files', () => {
  for (const name of TAB_HIDDEN_ALWAYS) {
    const file = `${TABS_DIR}${name}.tsx`;
    assert.ok(existsSync(file), `hidden tab "${name}" has no matching file: ${file}`);
  }
});

test('no tab name is both a primary item and an always-hidden item', () => {
  const primaryNames = new Set([...TAB_STAFF, ...TAB_TECH].map((i) => toTabName(i.path)));
  for (const name of TAB_HIDDEN_ALWAYS) {
    assert.ok(!primaryNames.has(name), `"${name}" is both primary and always-hidden`);
  }
});

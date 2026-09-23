/**
 * Nav-parity regression guard (docs/18-app-nav-parity.md's acceptance
 * criterion: "add an automated nav-parity check ... a test that asserts
 * each role's sidebar labels/order against this doc's lists"). Pure-logic
 * check against the exported nav data, not a rendered-component test --
 * apps/mobile has no React Native rendering harness set up (see
 * tests/session.test.ts / money.test.ts, both logic-only), so this is
 * scoped to what the existing node:test infra can actually check: the
 * label+order of the arrays SidebarNav.tsx renders from. If someone
 * reorders/renames a nav item without updating docs/18 (or vice versa),
 * this fails instead of the drift surviving to a live screenshot diff.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PRIMARY_STAFF, PRIMARY_TECH, MANAGE_STAFF, MANAGE_OWNER, MANAGE_EVERYONE } from '../src/components/sidebar-nav-data.ts';
import type { Item } from '../src/components/sidebar-nav-data.ts';

// docs/18 target, owner & dispatcher primary list. Messages is on that list
// too (gap-audit P0 #4 -- no thread backend yet) and deliberately absent
// here until it ships; update this list in the same commit that adds it.
const EXPECTED_PRIMARY_STAFF = ['Dashboard', 'Today', 'Agent', 'Leads', 'Schedule', 'Work', 'Customers', 'Messages', 'Money'];
// docs/18 target, technician primary list, minus Pay and Messages (neither
// has a production screen yet).
const EXPECTED_PRIMARY_TECH = ['Dashboard', 'Today', 'Schedule', 'Work', 'Time', 'Time off', 'Messages'];
// docs/18's Manage list, minus Notification preferences (no screen yet).
const EXPECTED_MANAGE_OWNER_EXTRA = ['Website'];
const EXPECTED_MANAGE_COMMON = ['Team & crews', 'Price book', 'Reports', 'Activity trail', 'Trust settings', 'My hours', 'Time off'];

test('owner/dispatcher primary sidebar matches docs/18, in order', () => {
  assert.deepEqual(PRIMARY_STAFF.map((i: Item) => i.label), EXPECTED_PRIMARY_STAFF);
});

test('technician primary sidebar matches docs/18 (built subset), in order', () => {
  assert.deepEqual(PRIMARY_TECH.map((i: Item) => i.label), EXPECTED_PRIMARY_TECH);
});

test('owner Manage section is Website + the common Manage list, in order', () => {
  assert.deepEqual(
    [...MANAGE_OWNER, ...MANAGE_STAFF, ...MANAGE_EVERYONE].map((i: Item) => i.label),
    [...EXPECTED_MANAGE_OWNER_EXTRA, ...EXPECTED_MANAGE_COMMON],
  );
});

test('dispatcher Manage section has no owner-only Website entry', () => {
  assert.deepEqual(MANAGE_STAFF.map((i: Item) => i.label).concat(MANAGE_EVERYONE.map((i: Item) => i.label)), EXPECTED_MANAGE_COMMON);
});

test('every primary path is unique within its role list (no duplicate destinations)', () => {
  for (const list of [PRIMARY_STAFF, PRIMARY_TECH]) {
    const paths = list.map((i: Item) => i.path);
    assert.equal(new Set(paths).size, paths.length, `duplicate path in ${JSON.stringify(paths)}`);
  }
});

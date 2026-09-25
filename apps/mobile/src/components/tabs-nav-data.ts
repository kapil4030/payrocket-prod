// Pure nav data for (tabs)/_layout.tsx, split out the same way
// sidebar-nav-data.ts is (see that file's header) so it can be imported from
// a plain node:test file. Kept free of JSX/react-native imports.
//
// docs/19 #2: "Desktop sidebar is simplified (Home/Agent/Inbox/...); the
// bottom tabs still show the old world incl. Leads." This file closes that
// gap by driving the phone tab bar off the SAME arrays the sidebar renders
// from (sidebar-nav-data's PRIMARY_STAFF / PRIMARY_TECH) instead of a
// hand-maintained second copy, so the two surfaces cannot drift again.
// tests/tabs-nav-parity.test.ts pins the result.
import { PRIMARY_STAFF, PRIMARY_TECH } from './sidebar-nav-data.ts';
import type { Item } from './sidebar-nav-data.ts';

// Every sidebar Item's path is "/<name>" for a name that matches a real
// (tabs)/<name>.tsx file -- true for every entry in PRIMARY_STAFF/TECH once
// inbox, schedule, work, timesheets and time-off moved into this group
// (docs/19 #2). Converts "/time-off" -> "time-off", the Tabs.Screen name.
export function toTabName(path: string): string {
  return path.replace(/^\//, '');
}

// The phone tab bar for each role, in order -- identical items/order/icons
// to the sidebar's primary list for that role.
export const TAB_STAFF: Item[] = PRIMARY_STAFF;
export const TAB_TECH: Item[] = PRIMARY_TECH;

// "More" (settings, team/price book/reports, sign-out) is the phone's
// equivalent of the sidebar's separate Manage section -- not part of either
// PRIMARY list, but every role needs it reachable. It's a registered route,
// surfaced from a header button rather than a tab slot: PRIMARY_STAFF is
// already 7 items and PRIMARY_TECH 6, matching "the 7-item nav" by name
// means not tacking an 8th/7th tab on top of that (a 390px phone already
// truncated "Customers" at 7 -- see (tabs)/_layout.tsx).
export const MORE_ROUTE = 'more';

// (tabs)/*.tsx files that must stay registered routes (imported internally
// by another screen, or reachable via a direct link) but are not primary
// nav for anyone, so they're hidden from the tab bar (href: null) rather
// than removed:
//  - leads: superseded by Inbox's "Requests" segment, which renders
//    LeadsScreen internally (inbox.tsx).
//  - jobs: superseded by Schedule (Board + Plan my week) and Work's "Jobs"
//    segment; still exported for BoardRow/JobCard, which both reuse.
export const TAB_HIDDEN_ALWAYS = ['leads', 'jobs'] as const;

// Pure nav data for SidebarNav.tsx, split out of the component so it can be
// imported from a plain node:test file (tests/sidebar-nav-parity.test.ts) --
// Node's --experimental-strip-types loader handles .ts but not .tsx, and
// apps/mobile has no React Native rendering harness to test the component
// itself against. Keep this file free of JSX/react-native imports.
import type Ionicons from '@expo/vector-icons/Ionicons';

export type IconName = keyof typeof Ionicons.glyphMap;
export interface Item {
  label: string;
  icon: IconName;
  path: string;
  /** One quiet line under the label naming what's inside (Work's "Quotes
   * · Jobs · Invoices") -- a content hint, not a second link. */
  sub?: string;
}

// SIMPLIFIED NAV (Kapil, Sep 24: "the left nav is overwhelming"). The
// prototype's 9-item list is cut to 7: Dashboard + Today merge into one
// Home (two screens both answered "what's happening now?"), and Leads +
// Messages merge into one Inbox (the backend already converges every
// channel into one card per caller — three people-tabs was one too many).
// Agent stays top-level by his explicit call. tests/sidebar-nav-parity.test.ts
// pins these lists; change both in the same commit.
export const PRIMARY_STAFF: Item[] = [
  { label: 'Home', icon: 'home', path: '/home', sub: 'Today · Pulse' },
  { label: 'Agent', icon: 'sparkles', path: '/agent' },
  { label: 'Inbox', icon: 'chatbubbles', path: '/inbox', sub: 'Requests · Messages' },
  { label: 'Schedule', icon: 'calendar', path: '/schedule' },
  { label: 'Work', icon: 'layers', path: '/work', sub: 'Quotes · Jobs · Invoices' },
  { label: 'Customers', icon: 'person-circle', path: '/customers' },
  { label: 'Money', icon: 'cash', path: '/money' },
];
export const PRIMARY_TECH: Item[] = [
  { label: 'Home', icon: 'home', path: '/home' },
  { label: 'Schedule', icon: 'calendar', path: '/schedule' },
  { label: 'Work', icon: 'layers', path: '/work', sub: 'Quotes · Jobs · Invoices' },
  { label: 'Time', icon: 'time-outline', path: '/timesheets' },
  { label: 'Time off', icon: 'airplane-outline', path: '/time-off' },
  { label: 'Inbox', icon: 'chatbubbles', path: '/inbox' },
];

export const MANAGE_STAFF: Item[] = [
  { label: 'Team & crews', icon: 'people-circle-outline', path: '/team' },
  { label: 'Price book', icon: 'pricetags-outline', path: '/pricebook' },
  { label: 'Reports', icon: 'bar-chart-outline', path: '/reports' },
  { label: 'Activity trail', icon: 'list-outline', path: '/activity' },
  { label: 'Trust settings', icon: 'options-outline', path: '/agent-settings' },
];
// Editing the public site is owner-only server-side (site.update); only the
// owner gets the nav entry, same convention as the owner-only crew rules.
export const MANAGE_OWNER: Item[] = [
  { label: 'Website', icon: 'globe-outline', path: '/website' },
];
export const MANAGE_EVERYONE: Item[] = [
  { label: 'My hours', icon: 'time-outline', path: '/timesheets' },
  { label: 'Time off', icon: 'airplane-outline', path: '/time-off' },
];

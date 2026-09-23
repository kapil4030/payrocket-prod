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
  /** One quiet line under the label naming what's inside (Work's "Estimates
   * · Jobs · Invoices") -- a content hint, not a second link. */
  sub?: string;
}

// Order + icons match docs/18-app-nav-parity.md's target sidebar list and
// its visual-parity icon column (Kapil's decision: the prototype's IA and
// look are the target). Messages shipped Sep 23 (thread backend 0011); Pay
// has no screen yet -- left off rather than linking to nothing; Jobs folds into Work per the doc's delta table (the (tabs)
// mobile tab bar keeps its own Jobs tab unchanged for now).
export const PRIMARY_STAFF: Item[] = [
  { label: 'Dashboard', icon: 'home', path: '/home' },
  { label: 'Today', icon: 'today', path: '/today' },
  { label: 'Agent', icon: 'sparkles', path: '/agent' },
  { label: 'Leads', icon: 'magnet-outline', path: '/leads' },
  { label: 'Schedule', icon: 'calendar', path: '/schedule' },
  { label: 'Work', icon: 'layers', path: '/work', sub: 'Estimates · Jobs · Invoices' },
  { label: 'Customers', icon: 'person-circle', path: '/customers' },
  { label: 'Messages', icon: 'chatbubbles', path: '/messages' },
  { label: 'Money', icon: 'cash', path: '/money' },
];
export const PRIMARY_TECH: Item[] = [
  { label: 'Dashboard', icon: 'home', path: '/home' },
  { label: 'Today', icon: 'today', path: '/today' },
  { label: 'Schedule', icon: 'calendar', path: '/schedule' },
  { label: 'Work', icon: 'layers', path: '/work', sub: 'Estimates · Jobs · Invoices' },
  { label: 'Time', icon: 'time-outline', path: '/timesheets' },
  { label: 'Time off', icon: 'airplane-outline', path: '/time-off' },
  { label: 'Messages', icon: 'chatbubbles', path: '/messages' },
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

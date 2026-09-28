import Ionicons from '@expo/vector-icons/Ionicons';
import { Redirect, Tabs, useRouter } from 'expo-router';
import React from 'react';
import { Pressable } from 'react-native';

import { TAB_HIDDEN_ALWAYS, TAB_STAFF, TAB_TECH, toTabName } from '@/components/tabs-nav-data';
import { useCommand } from '@/lib/data';
import { useLayout } from '@/lib/layout';
import { useOfflineQueueFlush } from '@/lib/offline-queue-runtime';
import { usePushRegistration } from '@/lib/push';
import { useSession, useSessionStore } from '@/lib/session-context';
import { Colors } from '@/lib/theme';

// Every (tabs)/*.tsx file. Expo Router auto-registers each one as a tab
// regardless of whether it's listed below, so anything not on the active
// role's list still needs an explicit entry here with href:null, or it
// shows up with a default, unlabeled tab button.
const ALL_TAB_NAMES = [
  'home', 'agent', 'inbox', 'schedule', 'work', 'customers', 'money',
  'timesheets', 'time-off', 'more', ...TAB_HIDDEN_ALWAYS,
];
// A header title for every name above, including ones hidden from THIS
// role's tab bar — More/Timesheets/etc. are still reached by a direct push
// (the More screen's own links, a deep link), and need a real header title
// rather than the route's raw file name.
const TITLES: Record<string, string> = {
  home: 'Home', agent: 'Agent', inbox: 'Inbox', schedule: 'Schedule', work: 'Work',
  customers: 'Customers', money: 'Money', timesheets: 'My hours', 'time-off': 'Time off',
  more: 'More', leads: 'Leads', jobs: 'Jobs',
};

function MoreButton() {
  const router = useRouter();
  return (
    <Pressable
      onPress={() => router.push('/more')}
      accessibilityRole="button"
      accessibilityLabel="More"
      hitSlop={8}
      style={{ paddingHorizontal: 16, paddingVertical: 6 }}
    >
      <Ionicons name="ellipsis-horizontal" color={Colors.white} size={22} />
    </Pressable>
  );
}

export default function TabsLayout() {
  const session = useSession();
  // At sidebar widths the persistent rail (root _layout) is the navigation;
  // rendering the bottom bar too would be double chrome — prototype parity.
  const { hasSidebar } = useLayout();
  const router = useRouter();
  const cmd = useCommand();
  const store = useSessionStore();
  // Every signed-in role wants push (docs/19 #4) — not staff-only like Agent.
  // Hooks run unconditionally, before the signed-out redirect below.
  usePushRegistration(session.status === 'signed_in', cmd);
  // Offline-tolerant tech flow (docs/19 #16): flush anything queued while
  // signal was out, on reconnect and again whenever this layout mounts.
  useOfflineQueueFlush(session.status === 'signed_in', session.status === 'signed_in' ? store.client() : null);
  if (session.status === 'signed_out') return <Redirect href="/sign-in" />;

  // Technicians live in Home (their day) and Jobs; the sales and money
  // surfaces are staff-only — hidden here, refused server-side regardless.
  const isTech = session.actor?.role === 'technician';

  // The phone tab bar mirrors the sidebar's PRIMARY_STAFF / PRIMARY_TECH
  // lists exactly — same items, same order, same icons (docs/19 #2:
  // "the bottom tabs still show the old world incl. Leads"). "More" (Team,
  // Price book, Reports, settings, sign-out) is a header button rather than
  // a tab slot: the two PRIMARY lists are already sized to "the 7-item nav"
  // (7 staff / 6 tech), and a phone already truncated "Customers" at 7 tabs,
  // so an 8th/7th would only make that worse. Search (docs/19 #18, Opus)
  // already owns headerRight on phones, so More takes headerLeft; on
  // sidebar widths neither shows — the sidebar has its own search box and
  // Manage section instead.
  const active = isTech ? TAB_TECH : TAB_STAFF;
  const activeNames = new Set(active.map((i) => toTabName(i.path)));

  return (
    <Tabs
      tabBar={hasSidebar ? () => null : undefined}
      screenOptions={{
        tabBarLabelStyle: { fontSize: 10 },
        headerStyle: { backgroundColor: Colors.navy },
        headerTintColor: Colors.white,
        headerLeft: hasSidebar ? undefined : () => <MoreButton />,
        // Phones have no sidebar: global search lives in the header (docs/19 #18, Opus).
        headerRight: hasSidebar ? undefined : () => (
          <Pressable onPress={() => router.push('/search' as never)} accessibilityRole="search" accessibilityLabel="Search" style={{ paddingHorizontal: 14, paddingVertical: 8 }}>
            <Ionicons name="search" size={20} color={Colors.white} />
          </Pressable>
        ),
        tabBarActiveTintColor: Colors.accent,
        tabBarInactiveTintColor: Colors.slate,
        tabBarStyle: { backgroundColor: Colors.white },
        sceneStyle: { backgroundColor: Colors.paper },
      }}
    >
      {active.map((item) => (
        <Tabs.Screen
          key={item.path}
          name={toTabName(item.path)}
          options={{
            title: item.label,
            tabBarIcon: ({ color, size }) => <Ionicons name={item.icon} color={color} size={size} />,
          }}
        />
      ))}
      {ALL_TAB_NAMES.filter((n) => !activeNames.has(n)).map((n) => (
        <Tabs.Screen
          key={n}
          name={n}
          // More's own header shouldn't offer a button back into itself.
          options={{ href: null, title: TITLES[n], headerLeft: n === 'more' ? () => null : undefined }}
        />
      ))}
    </Tabs>
  );
}

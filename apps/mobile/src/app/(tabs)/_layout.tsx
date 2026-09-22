import Ionicons from '@expo/vector-icons/Ionicons';
import { Redirect, Tabs, useRouter } from 'expo-router';
import React from 'react';
import { Platform, useWindowDimensions, View } from 'react-native';

import { useSession, useSessionStore } from '@/lib/session-context';
import { Colors } from '@/lib/theme';
import { WEB_SIDEBAR_BREAKPOINT, WebSidebarNav } from '@/components/WebSidebarNav';

export default function TabsLayout() {
  const session = useSession();
  const store = useSessionStore();
  const router = useRouter();
  const { width } = useWindowDimensions();
  if (session.status === 'signed_out') return <Redirect href="/sign-in" />;

  // Technicians live in Home (their day) and Jobs; the sales and money
  // surfaces are staff-only — hidden here, refused server-side regardless.
  const isTech = session.actor?.role === 'technician';

  // Reported live 2026-09-22: at full browser width the app still "shows as
  // a mobile app" -- bottom tab bar, no site nav, and several sections
  // (Reports, My hours, Team, ...) read as missing because they only lived
  // under More. Past this breakpoint, swap the bottom tab bar for a
  // persistent left sidebar that also surfaces those nested routes
  // directly; below it, behavior is unchanged. See WebSidebarNav.tsx.
  const isWideWeb = Platform.OS === 'web' && width >= WEB_SIDEBAR_BREAKPOINT;

  async function signOut() {
    await store.signOut();
    router.replace('/sign-in');
  }

  const tabs = (
    <Tabs
      screenOptions={{
        headerStyle: { backgroundColor: Colors.navy },
        headerTintColor: Colors.white,
        tabBarActiveTintColor: Colors.accent,
        tabBarInactiveTintColor: Colors.slate,
        tabBarStyle: isWideWeb ? { display: 'none' } : { backgroundColor: Colors.white },
        sceneStyle: { backgroundColor: Colors.paper },
      }}
    >
      <Tabs.Screen
        name="home"
        options={{ title: 'Home', tabBarIcon: ({ color, size }) => <Ionicons name="home" color={color} size={size} /> }}
      />
      <Tabs.Screen
        name="leads"
        options={{ title: 'Leads', href: isTech ? null : undefined, tabBarIcon: ({ color, size }) => <Ionicons name="flash" color={color} size={size} /> }}
      />
      <Tabs.Screen
        name="agent"
        options={{ title: 'Agent', href: isTech ? null : undefined, tabBarIcon: ({ color, size }) => <Ionicons name="hardware-chip" color={color} size={size} /> }}
      />
      <Tabs.Screen
        name="jobs"
        options={{ title: 'Jobs', tabBarIcon: ({ color, size }) => <Ionicons name="hammer" color={color} size={size} /> }}
      />
      <Tabs.Screen
        name="customers"
        options={{ title: 'Customers', href: isTech ? null : undefined, tabBarIcon: ({ color, size }) => <Ionicons name="people" color={color} size={size} /> }}
      />
      <Tabs.Screen
        name="money"
        options={{ title: 'Money', href: isTech ? null : undefined, tabBarIcon: ({ color, size }) => <Ionicons name="cash" color={color} size={size} /> }}
      />
      <Tabs.Screen
        name="more"
        options={{ title: isWideWeb ? 'Settings' : 'More', tabBarIcon: ({ color, size }) => <Ionicons name="sparkles" color={color} size={size} /> }}
      />
    </Tabs>
  );

  if (!isWideWeb) return tabs;

  const me = session.actor;
  return (
    <View style={{ flex: 1, flexDirection: 'row' }}>
      <WebSidebarNav
        role={me?.role}
        actorLabel={me ? `${me.name} · ${me.role} · ${me.tenantName}` : undefined}
        onSignOut={() => void signOut()}
      />
      <View style={{ flex: 1 }}>
        {tabs}
      </View>
    </View>
  );
}

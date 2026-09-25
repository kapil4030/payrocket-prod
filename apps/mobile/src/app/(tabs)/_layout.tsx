import Ionicons from '@expo/vector-icons/Ionicons';
import { Redirect, Tabs, useRouter } from 'expo-router';
import React from 'react';
import { Pressable } from 'react-native';

import { useLayout } from '@/lib/layout';
import { useSession } from '@/lib/session-context';
import { Colors } from '@/lib/theme';

export default function TabsLayout() {
  const session = useSession();
  // At sidebar widths the persistent rail (root _layout) is the navigation;
  // rendering the bottom bar too would be double chrome — prototype parity.
  const { hasSidebar } = useLayout();
  const router = useRouter();
  if (session.status === 'signed_out') return <Redirect href="/sign-in" />;

  // Technicians live in Home (their day) and Jobs; the sales and money
  // surfaces are staff-only — hidden here, refused server-side regardless.
  const isTech = session.actor?.role === 'technician';

  return (
    <Tabs
      tabBar={hasSidebar ? () => null : undefined}
      screenOptions={{
        tabBarLabelStyle: { fontSize: 10 }, // 7 tabs on a 390px phone: "Customers" was truncated
        headerStyle: { backgroundColor: Colors.navy },
        headerTintColor: Colors.white,
        tabBarActiveTintColor: Colors.accent,
        tabBarInactiveTintColor: Colors.slate,
        tabBarStyle: { backgroundColor: Colors.white },
        sceneStyle: { backgroundColor: Colors.paper },
        // Phones have no sidebar: global search lives in the header (docs/19 #18).
        headerRight: hasSidebar ? undefined : () => (
          <Pressable onPress={() => router.push('/search' as never)} accessibilityRole="search" accessibilityLabel="Search" style={{ paddingHorizontal: 14, paddingVertical: 8 }}>
            <Ionicons name="search" size={20} color={Colors.white} />
          </Pressable>
        ),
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
        options={{ title: 'More', tabBarIcon: ({ color, size }) => <Ionicons name="sparkles" color={color} size={size} /> }}
      />
    </Tabs>
  );
}

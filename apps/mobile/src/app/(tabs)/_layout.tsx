import Ionicons from '@expo/vector-icons/Ionicons';
import { Redirect, Tabs } from 'expo-router';
import React from 'react';

import { useSession } from '@/lib/session-context';
import { Colors } from '@/lib/theme';

export default function TabsLayout() {
  const session = useSession();
  if (session.status === 'signed_out') return <Redirect href="/sign-in" />;

  return (
    <Tabs
      screenOptions={{
        headerStyle: { backgroundColor: Colors.navy },
        headerTintColor: Colors.white,
        tabBarActiveTintColor: Colors.accent,
        tabBarInactiveTintColor: Colors.slate,
        tabBarStyle: { backgroundColor: Colors.white },
        sceneStyle: { backgroundColor: Colors.paper },
      }}
    >
      <Tabs.Screen
        name="home"
        options={{ title: 'Home', tabBarIcon: ({ color, size }) => <Ionicons name="home" color={color} size={size} /> }}
      />
      <Tabs.Screen
        name="leads"
        options={{ title: 'Leads', tabBarIcon: ({ color, size }) => <Ionicons name="flash" color={color} size={size} /> }}
      />
    </Tabs>
  );
}

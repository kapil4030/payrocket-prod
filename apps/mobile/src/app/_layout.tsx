import { Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import React from 'react';

import { NoticeHost } from '@/lib/notice';
import { SessionProvider } from '@/lib/session-context';
import { Colors } from '@/lib/theme';

export default function RootLayout() {
  return (
    <SessionProvider>
      <StatusBar style="light" />
      <Stack
        screenOptions={{
          headerStyle: { backgroundColor: Colors.navy },
          headerTintColor: Colors.white,
          contentStyle: { backgroundColor: Colors.paper },
        }}
      >
        <Stack.Screen name="index" options={{ headerShown: false }} />
        <Stack.Screen name="sign-in" options={{ headerShown: false }} />
        <Stack.Screen name="forgot-password" options={{ headerShown: false }} />
        <Stack.Screen name="reset-password" options={{ headerShown: false }} />
        <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
        <Stack.Screen name="job/[id]" options={{ title: 'Job' }} />
        <Stack.Screen name="agent-settings" options={{ title: 'Trust settings' }} />
        <Stack.Screen name="customer/[id]" options={{ title: 'Customer' }} />
        <Stack.Screen name="estimate/[id]" options={{ title: 'Quote' }} />
        <Stack.Screen name="invoice/[id]" options={{ title: 'Invoice' }} />
        <Stack.Screen name="team" options={{ title: 'Team & crews' }} />
        <Stack.Screen name="pricebook" options={{ title: 'Price book' }} />
        <Stack.Screen name="activity" options={{ title: 'Activity' }} />
        <Stack.Screen name="timesheets" options={{ title: 'My hours' }} />
        <Stack.Screen name="reports" options={{ title: 'Reports' }} />
      </Stack>
      <NoticeHost />
    </SessionProvider>
  );
}

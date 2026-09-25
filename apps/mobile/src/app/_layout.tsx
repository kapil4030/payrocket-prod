import { Stack, usePathname, useRouter } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import React, { useEffect } from 'react';
import { Platform, Pressable, Text, View } from 'react-native';

import { SidebarNav } from '@/components/SidebarNav';
import { useLayout } from '@/lib/layout';
import { NoticeHost } from '@/lib/notice';
import { SessionProvider, useSession } from '@/lib/session-context';
import { Colors } from '@/lib/theme';

/**
 * The app frame — ported from the prototype's root layout. At >= 768px the
 * persistent SidebarNav rail sits beside the whole navigator (bottom tabs
 * hide themselves, see (tabs)/_layout), so pushed screens never cover the
 * nav. Public pages get no chrome: sign-in and password recovery, and the
 * customer's /s/[code] pages — a homeowner opening their quote must never
 * see the business's app shell.
 */
function AppFrame({ children }: { children: React.ReactNode }) {
  const { hasSidebar } = useLayout();
  const session = useSession();
  const pathname = usePathname();

  const isPublic =
    pathname === '/sign-in' ||
    pathname === '/forgot-password' ||
    pathname === '/reset-password' ||
    pathname.startsWith('/s/') ||
    pathname.startsWith('/p/') ||
    pathname.startsWith('/site/');
  const showSidebar = hasSidebar && !isPublic && session.status === 'signed_in';
  const router = useRouter();
  const canSearch = !isPublic && session.status === 'signed_in';

  // ⌘K / Ctrl+K opens global search from anywhere in the signed-in app (docs/19 #18).
  useEffect(() => {
    if (Platform.OS !== 'web' || !canSearch) return undefined;
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); router.push('/search' as never); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [canSearch, router]);

  return (
    <View style={{ flex: 1, flexDirection: 'row', backgroundColor: Colors.paper }}>
      {showSidebar ? <SidebarNav /> : null}
      <View style={{ flex: 1 }}>{children}</View>
    </View>
  );
}

export default function RootLayout() {
  return (
    <SessionProvider>
      <StatusBar style="light" />
      <AppFrame>
        <Stack
          screenOptions={({ navigation }) => ({
            headerStyle: { backgroundColor: Colors.navy },
            headerTintColor: Colors.white,
            contentStyle: { backgroundColor: Colors.paper },
            // A screen opened straight from a link (texted, bookmarked, refreshed) has no history, so
            // the header had no way out (docs/17 P1). Offer Home instead of a dead end.
            headerLeft: navigation.canGoBack() ? undefined : () => <HomeLink />,
          })}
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
          <Stack.Screen name="today" options={{ title: 'Today' }} />
          <Stack.Screen name="schedule" options={{ title: 'Schedule' }} />
          <Stack.Screen name="work" options={{ title: 'Work' }} />
          <Stack.Screen name="website" options={{ title: 'Website' }} />
          <Stack.Screen name="messages" options={{ title: 'Messages' }} />
          <Stack.Screen name="thread" options={{ title: 'Conversation' }} />
          <Stack.Screen name="time-off" options={{ title: 'Time off' }} />
          <Stack.Screen name="search" options={{ title: 'Search' }} />
          <Stack.Screen name="site/[slug]" options={{ headerShown: false }} />
          {/* Customer-facing pages carry their own business header; never show the raw route. */}
          <Stack.Screen name="s/[code]" options={{ title: 'Payrocket', headerShown: false }} />
          <Stack.Screen name="p/[code]" options={{ title: 'Payrocket', headerShown: false }} />
        </Stack>
      </AppFrame>
      <NoticeHost />
    </SessionProvider>
  );
}

function HomeLink() {
  const router = useRouter();
  return (
    <Pressable onPress={() => router.replace('/home' as never)} accessibilityRole="button" accessibilityLabel="Home" style={{ paddingHorizontal: 12, paddingVertical: 6 }}>
      <Text style={{ color: Colors.white, fontWeight: '700' }}>‹ Home</Text>
    </Pressable>
  );
}

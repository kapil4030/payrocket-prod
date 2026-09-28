import { Stack, usePathname, useRouter } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import type { ErrorBoundaryProps } from 'expo-router';
import React, { useEffect, useRef } from 'react';
import { Platform, Pressable, Text, View } from 'react-native';

import { SidebarNav } from '@/components/SidebarNav';
import { useLayout } from '@/lib/layout';
import { NoticeHost } from '@/lib/notice';
import { SessionProvider, useSession } from '@/lib/session-context';
import { installCrashHandlers, reportCrash, setTelemetryUser, trackScreen } from '@/lib/telemetry';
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

  // Telemetry (docs/20): who is signed in (internal ids only), screen views by route pattern,
  // and browser-level crash hooks. All no-ops until the build carries a key.
  const pathRef = useRef(pathname);
  pathRef.current = pathname;
  const actor = session.status === 'signed_in' ? session.actor : null;
  useEffect(() => {
    setTelemetryUser(actor ? { actorId: actor.actorId, tenantId: actor.tenantId, role: actor.role } : null);
  }, [actor]);
  useEffect(() => { installCrashHandlers(() => pathRef.current); }, []);
  useEffect(() => { if (actor) trackScreen(pathname); }, [pathname, actor]);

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
          {/* docs/19 S11: a clean, print-friendly receipt — its own header, no app chrome to print. */}
          <Stack.Screen name="receipt/[id]" options={{ title: 'Receipt', headerShown: false }} />
          <Stack.Screen name="team" options={{ title: 'Team & crews' }} />
          <Stack.Screen name="pricebook" options={{ title: 'Price book' }} />
          <Stack.Screen name="activity" options={{ title: 'Activity' }} />
          <Stack.Screen name="reports" options={{ title: 'Reports' }} />
          <Stack.Screen name="today" options={{ title: 'Today' }} />
          <Stack.Screen name="website" options={{ title: 'Website' }} />
          <Stack.Screen name="messages" options={{ title: 'Messages' }} />
          <Stack.Screen name="thread" options={{ title: 'Conversation' }} />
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

/** Any render crash below the root lands here (expo-router's route ErrorBoundary): report it, then
 * offer a way back instead of a blank screen — the Sep 23 job-page crash was a blank screen. */
export function ErrorBoundary({ error, retry }: ErrorBoundaryProps) {
  const pathname = usePathname();
  useEffect(() => { reportCrash(error, pathname); }, [error, pathname]);
  return (
    <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24, backgroundColor: Colors.paper }}>
      <Text style={{ fontSize: 20, fontWeight: '800', color: Colors.navy, marginBottom: 8 }}>Something broke on this screen.</Text>
      <Text style={{ color: Colors.slate, textAlign: 'center', marginBottom: 16 }}>Try again, or head home. If it keeps happening, tell us what you tapped.</Text>
      <View style={{ flexDirection: 'row', gap: 12 }}>
        <Pressable onPress={() => void retry()} accessibilityRole="button" style={{ backgroundColor: Colors.accent, paddingHorizontal: 16, paddingVertical: 10, borderRadius: 10 }}>
          <Text style={{ color: Colors.white, fontWeight: '700' }}>Try again</Text>
        </Pressable>
        <HomeLinkDark />
      </View>
    </View>
  );
}

function HomeLinkDark() {
  const router = useRouter();
  return (
    <Pressable onPress={() => router.replace('/home' as never)} accessibilityRole="button" style={{ borderWidth: 1, borderColor: Colors.line, paddingHorizontal: 16, paddingVertical: 10, borderRadius: 10 }}>
      <Text style={{ color: Colors.navy, fontWeight: '700' }}>Home</Text>
    </Pressable>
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

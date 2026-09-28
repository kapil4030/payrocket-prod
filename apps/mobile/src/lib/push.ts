/**
 * Push registration (docs/19 #4): ask the OS for permission, get an Expo
 * push token, hand it to the server (user.registerPushToken). Best-effort
 * end to end, same spirit as every other rail in this app — a phone that
 * says no, a simulator, the web build, or a project with no EAS projectId
 * yet (K's flip, same shape as docs/19 #5's Stripe/Twilio/Resend keys) all
 * degrade to "no push for this session," never a crash.
 *
 * Call `usePushRegistration()` once, from anywhere already gated on
 * session.status === 'signed_in' (the (tabs) layout — every signed-in role
 * wants push, not just one).
 */
import { useEffect, useRef } from 'react';
import { Platform } from 'react-native';
import Constants from 'expo-constants';

import type { CommandRunner } from './data';

// Lazy/dynamic: expo-notifications touches native modules at import time on
// some platforms, and the web bundle (this app ships one, `expo export
// --platform web`) has no push story — importing it eagerly would be one
// more thing that can throw before we've even checked Platform.OS.
async function loadNotifications() {
  if (Platform.OS === 'web') return null;
  try {
    return await import('expo-notifications');
  } catch {
    return null;
  }
}

let handlerSet = false;

async function getExpoPushToken(): Promise<string | null> {
  const Notifications = await loadNotifications();
  if (!Notifications) return null;

  if (!handlerSet) {
    // Foreground behavior: still show something (the badge/sound belong to
    // the OS once backgrounded; this only covers "app open when it lands").
    Notifications.setNotificationHandler({
      handleNotification: async () => ({
        shouldShowAlert: true,
        shouldPlaySound: false,
        shouldSetBadge: false,
        shouldShowBanner: true,
        shouldShowList: true,
      }),
    });
    handlerSet = true;
  }

  try {
    const existing = await Notifications.getPermissionsAsync();
    let status = existing.status;
    if (status !== 'granted') {
      const asked = await Notifications.requestPermissionsAsync();
      status = asked.status;
    }
    if (status !== 'granted') return null;

    if (Platform.OS === 'android') {
      await Notifications.setNotificationChannelAsync('default', {
        name: 'default',
        importance: Notifications.AndroidImportance.DEFAULT,
      });
    }

    // Expo push tokens need the EAS projectId once the app is built outside
    // Expo Go — absent (no EAS project created yet, docs/19 #5-style vendor
    // flip), this throws; caught below, same as everything else here.
    const projectId = (Constants.expoConfig?.extra as { eas?: { projectId?: string } } | undefined)?.eas?.projectId
      ?? Constants.easConfig?.projectId;
    const { data } = await Notifications.getExpoPushTokenAsync(projectId ? { projectId } : undefined);
    return data ?? null;
  } catch {
    return null;
  }
}

/**
 * Registers this device's push token on sign-in and keeps it fresh if Expo
 * ever rotates it. Never throws, never blocks render — a command failure
 * here is invisible to the user by design (it's plumbing, not a feature).
 */
export function usePushRegistration(signedIn: boolean, cmd: CommandRunner): void {
  const registered = useRef<string | null>(null);

  useEffect(() => {
    if (!signedIn) return;
    let cancelled = false;

    void (async () => {
      const token = await getExpoPushToken();
      if (!token || cancelled || registered.current === token) return;
      registered.current = token;
      await cmd.run('user.registerPushToken', { expoToken: token, platform: Platform.OS as 'ios' | 'android' | 'web' });
    })();

    let sub: { remove: () => void } | undefined;
    void loadNotifications().then((Notifications) => {
      if (!Notifications || cancelled) return;
      // Expo rotates a device's token occasionally; re-register rather than
      // let notify.ts keep firing at a dead one.
      sub = Notifications.addPushTokenListener(async (t) => {
        const token = t?.data;
        if (!token || registered.current === token) return;
        registered.current = token;
        await cmd.run('user.registerPushToken', { expoToken: token, platform: Platform.OS as 'ios' | 'android' | 'web' });
      });
    });

    return () => {
      cancelled = true;
      sub?.remove();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- cmd.run is stable per useCommand() instance's lifetime; re-subscribing on every render would re-fire the permission dance.
  }, [signedIn]);
}

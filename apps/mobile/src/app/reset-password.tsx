/**
 * Reset password -- the landing half of forgot-password.tsx's recovery
 * email. GoTrue's default (implicit) recovery flow sends the user back here
 * with the session tokens in the URL HASH fragment (#access_token=...&
 * type=recovery&refresh_token=...), not a query param, because this app
 * calls the raw Auth REST API rather than the supabase-js SDK (no PKCE
 * code-exchange dance wired up anywhere else in the app either). Web only
 * for now, same as the rest of the customer-facing share/pay pages --
 * there's no deep-link handling for this on native yet.
 */
import React, { useEffect, useState } from 'react';
import { KeyboardAvoidingView, Platform, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { useRouter } from 'expo-router';

import { SUPABASE_ANON_KEY, SUPABASE_URL } from '@/lib/config';
import { Colors, FontSizes, Radius, Spacing } from '@/lib/theme';

function parseRecoveryToken(): { accessToken: string | null; isRecovery: boolean } {
  if (Platform.OS !== 'web' || typeof window === 'undefined') return { accessToken: null, isRecovery: false };
  const hash = window.location.hash?.replace(/^#/, '') ?? '';
  const params = new URLSearchParams(hash);
  const accessToken = params.get('access_token');
  const type = params.get('type');
  // r5 M2: the recovery tokens must not stay in the address bar / browser history once read
  if (hash) window.history.replaceState(null, '', window.location.pathname + window.location.search);
  return { accessToken, isRecovery: type === 'recovery' && Boolean(accessToken) };
}

export default function ResetPasswordScreen() {
  const router = useRouter();
  const [accessToken, setAccessToken] = useState<string | null>(null);
  const [linkValid, setLinkValid] = useState<boolean | null>(null); // null while checking
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (Platform.OS !== 'web') {
      setLinkValid(false);
      return;
    }
    const { accessToken: token, isRecovery } = parseRecoveryToken();
    setAccessToken(token);
    setLinkValid(isRecovery);
  }, []);

  async function submit() {
    if (busy || !accessToken) return;
    if (password.length < 8) {
      setError('Use at least 8 characters.');
      return;
    }
    if (password !== confirm) {
      setError("Those passwords don't match.");
      return;
    }
    setError(null);
    setBusy(true);
    try {
      const res = await fetch(`${SUPABASE_URL.replace(/\/+$/, '')}/auth/v1/user`, {
        method: 'PUT',
        headers: {
          'content-type': 'application/json',
          apikey: SUPABASE_ANON_KEY,
          authorization: `Bearer ${accessToken}`,
        },
        body: JSON.stringify({ password }),
      });
      if (!res.ok) {
        const json = await res.json().catch(() => ({}) as { error_description?: string; msg?: string });
        setError(json.error_description ?? json.msg ?? `Couldn't update your password (HTTP ${res.status}). The link may have expired -- request a new one.`);
        setBusy(false);
        return;
      }
      // a password change ends every other session of this login (r5 M2): a thief's refresh token dies here
      await fetch(`${SUPABASE_URL.replace(/\/+$/, '')}/auth/v1/logout?scope=global`, {
        method: 'POST', headers: { apikey: SUPABASE_ANON_KEY, authorization: `Bearer ${accessToken}` },
      }).catch(() => undefined);
      setDone(true);
      setTimeout(() => router.replace('/sign-in'), 1600);
    } catch {
      setError("Couldn't reach the server. Check your connection and try again.");
    }
    setBusy(false);
  }

  return (
    <KeyboardAvoidingView style={styles.screen} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <View style={styles.card}>
        <Text style={styles.logo}>Payrocket</Text>
        <Text style={styles.tagline}>Set a new password</Text>

        {linkValid === null ? (
          <Text style={styles.body}>Checking your link…</Text>
        ) : !linkValid ? (
          <>
            <Text style={styles.body}>
              {Platform.OS !== 'web'
                ? 'Open the link from your email on the web to reset your password.'
                : "This reset link is invalid or has expired -- request a new one."}
            </Text>
            <Pressable style={styles.button} onPress={() => router.replace('/forgot-password')} accessibilityRole="button">
              <Text style={styles.buttonText}>Request a new link</Text>
            </Pressable>
          </>
        ) : done ? (
          <Text style={styles.body}>Password updated. Taking you to sign in…</Text>
        ) : (
          <>
            <Text style={styles.label}>New password</Text>
            <TextInput
              value={password}
              onChangeText={setPassword}
              secureTextEntry
              placeholder="••••••••"
              placeholderTextColor={Colors.gray}
              style={styles.input}
              accessibilityLabel="New password"
            />
            <Text style={styles.label}>Confirm password</Text>
            <TextInput
              value={confirm}
              onChangeText={setConfirm}
              secureTextEntry
              placeholder="••••••••"
              placeholderTextColor={Colors.gray}
              style={styles.input}
              onSubmitEditing={submit}
              accessibilityLabel="Confirm password"
            />
            {error ? <Text style={styles.error}>{error}</Text> : null}
            <Pressable style={[styles.button, busy && { opacity: 0.6 }]} onPress={submit} disabled={busy} accessibilityRole="button">
              <Text style={styles.buttonText}>{busy ? 'Saving…' : 'Save new password'}</Text>
            </Pressable>
          </>
        )}
      </View>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: Colors.navy, alignItems: 'center', justifyContent: 'center', padding: Spacing.lg },
  card: { width: '100%', maxWidth: 420, backgroundColor: Colors.white, borderRadius: Radius.lg, padding: Spacing.xxl },
  logo: { fontSize: FontSizes.xxl, fontWeight: '900', color: Colors.navy, textAlign: 'center' },
  tagline: { fontSize: FontSizes.sm, color: Colors.slate, textAlign: 'center', marginTop: Spacing.xs, marginBottom: Spacing.xl },
  label: { fontSize: FontSizes.xs, fontWeight: '700', color: Colors.slate, marginBottom: Spacing.xs, marginTop: Spacing.sm },
  body: { fontSize: FontSizes.sm, color: Colors.ink, textAlign: 'center', lineHeight: 20 },
  input: {
    borderWidth: 1, borderColor: Colors.line, borderRadius: Radius.md, paddingHorizontal: Spacing.md,
    paddingVertical: 10, fontSize: FontSizes.base, color: Colors.ink, backgroundColor: Colors.paper,
  },
  error: { marginTop: Spacing.md, color: Colors.danger, fontSize: FontSizes.sm },
  button: {
    marginTop: Spacing.xl, backgroundColor: Colors.accent, borderRadius: Radius.md,
    paddingVertical: Spacing.md, alignItems: 'center',
  },
  buttonText: { color: Colors.white, fontWeight: '800', fontSize: FontSizes.base },
});

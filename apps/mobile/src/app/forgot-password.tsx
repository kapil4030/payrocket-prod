/**
 * Forgot password -- there was no way for a customer or owner to recover a
 * lost password at all (reported live 2026-09-22: "dont know how customers
 * can use forgot password"). This screen requests a Supabase Auth recovery
 * email; reset-password.tsx handles the link it sends.
 *
 * Uses raw fetch against GoTrue's /auth/v1/recover, matching session.ts's
 * style (this app has no supabase-js client). Deliberately shows the same
 * "sent" confirmation whether or not the email has an account, so this can't
 * be used to enumerate registered emails.
 *
 * Note for whoever picks this up next: this project's Supabase Auth has no
 * custom SMTP configured (smtp_host was null) -- recovery mail rides the
 * default Supabase mailer, which is low-volume and can be slow/spam-filtered.
 * Site URL + redirect allow-list were pointed at localhost:3000 (i.e. every
 * auth email link was dead in production) -- fixed to app.payrocket.ai as
 * part of this change, but real deliverability still depends on Resend
 * landing (see WHILE-YOU-SLEPT 2026-09-22).
 */
import React, { useState } from 'react';
import { KeyboardAvoidingView, Platform, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { useRouter } from 'expo-router';

import { SUPABASE_ANON_KEY, SUPABASE_URL } from '@/lib/config';
import { Colors, FontSizes, Radius, Spacing } from '@/lib/theme';

function redirectTarget(): string {
  if (typeof window !== 'undefined' && window.location?.origin) return `${window.location.origin}/reset-password`;
  return 'https://app.payrocket.ai/reset-password';
}

export default function ForgotPasswordScreen() {
  const router = useRouter();
  const [email, setEmail] = useState('');
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit() {
    if (busy) return;
    const value = email.trim();
    if (!value) {
      setError('Enter your email to continue.');
      return;
    }
    setError(null);
    setBusy(true);
    try {
      const res = await fetch(
        `${SUPABASE_URL.replace(/\/+$/, '')}/auth/v1/recover?redirect_to=${encodeURIComponent(redirectTarget())}`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json', apikey: SUPABASE_ANON_KEY },
          body: JSON.stringify({ email: value }),
        },
      );
      // GoTrue returns 200 with {} whether or not the email has an account
      // (that's intentional, to avoid leaking which emails are registered).
      // Only a real request failure (bad request, rate limit, network) should
      // surface as an error here.
      if (!res.ok && res.status !== 429) {
        const json = await res.json().catch(() => ({}) as { error_description?: string; msg?: string });
        setError(json.error_description ?? json.msg ?? `Couldn't send that (HTTP ${res.status}). Try again in a minute.`);
        setBusy(false);
        return;
      }
      setSent(true);
    } catch {
      setError("Couldn't reach the server. Check your connection and try again.");
    }
    setBusy(false);
  }

  return (
    <KeyboardAvoidingView style={styles.screen} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <View style={styles.card}>
        <Text style={styles.logo}>Payrocket</Text>
        <Text style={styles.tagline}>Reset your password</Text>

        {sent ? (
          <>
            <Text style={styles.body}>
              If {email.trim()} has a Payrocket account, we've sent a link to reset the password. It can take a few
              minutes to arrive -- check spam too.
            </Text>
            <Pressable style={styles.button} onPress={() => router.replace('/sign-in')} accessibilityRole="button">
              <Text style={styles.buttonText}>Back to sign in</Text>
            </Pressable>
          </>
        ) : (
          <>
            <Text style={styles.label}>Email</Text>
            <TextInput
              value={email}
              onChangeText={setEmail}
              autoCapitalize="none"
              autoComplete="email"
              keyboardType="email-address"
              placeholder="you@company.com"
              placeholderTextColor={Colors.gray}
              style={styles.input}
              onSubmitEditing={submit}
              accessibilityLabel="Email"
            />
            {error ? <Text style={styles.error}>{error}</Text> : null}
            <Pressable style={[styles.button, busy && { opacity: 0.6 }]} onPress={submit} disabled={busy} accessibilityRole="button">
              <Text style={styles.buttonText}>{busy ? 'Sending…' : 'Send reset link'}</Text>
            </Pressable>
            <Pressable onPress={() => router.back()} accessibilityRole="button">
              <Text style={styles.devLink}>Back to sign in</Text>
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
  body: { fontSize: FontSizes.sm, color: Colors.ink, textAlign: 'center', lineHeight: 20, marginBottom: Spacing.lg },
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
  devLink: { marginTop: Spacing.lg, textAlign: 'center', color: Colors.info, fontSize: FontSizes.xs, fontWeight: '600' },
});

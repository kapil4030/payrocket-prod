import React, { useState } from 'react';
import { KeyboardAvoidingView, Platform, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { useRouter } from 'expo-router';

import { useSession, useSessionStore } from '@/lib/session-context';
import { Colors, FontSizes, Radius, Spacing } from '@/lib/theme';

export default function SignInScreen() {
  const store = useSessionStore();
  const session = useSession();
  const router = useRouter();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [devToken, setDevToken] = useState('');
  const [showDev, setShowDev] = useState(false);
  const [busy, setBusy] = useState(false);

  async function submit() {
    if (busy) return;
    setBusy(true);
    const ok = showDev && devToken.trim()
      ? await store.signInWithToken(devToken.trim())
      : await store.signIn(email.trim(), password);
    setBusy(false);
    if (ok) router.replace('/home');
  }

  return (
    <KeyboardAvoidingView style={styles.screen} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <View style={styles.card}>
        <Text style={styles.logo}>Field OS</Text>
        <Text style={styles.tagline}>The operating system for your field business</Text>

        {!showDev ? (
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
              accessibilityLabel="Email"
            />
            <Text style={styles.label}>Password</Text>
            <TextInput
              value={password}
              onChangeText={setPassword}
              secureTextEntry
              placeholder="••••••••"
              placeholderTextColor={Colors.gray}
              style={styles.input}
              onSubmitEditing={submit}
              accessibilityLabel="Password"
            />
          </>
        ) : (
          <>
            <Text style={styles.label}>Dev JWT (local stack only)</Text>
            <TextInput
              value={devToken}
              onChangeText={setDevToken}
              autoCapitalize="none"
              placeholder="eyJhbGciOiJIUzI1NiIs…"
              placeholderTextColor={Colors.gray}
              style={[styles.input, { fontSize: FontSizes.xs }]}
              multiline
              accessibilityLabel="Dev JWT"
            />
          </>
        )}

        {session.error ? <Text style={styles.error}>{session.error}</Text> : null}

        <Pressable style={[styles.button, busy && { opacity: 0.6 }]} onPress={submit} disabled={busy} accessibilityRole="button">
          <Text style={styles.buttonText}>{busy ? 'Signing in…' : 'Sign in'}</Text>
        </Pressable>

        <Pressable onPress={() => setShowDev((v) => !v)} accessibilityRole="button">
          <Text style={styles.devLink}>{showDev ? 'Use email & password' : 'Developer: sign in with a token'}</Text>
        </Pressable>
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

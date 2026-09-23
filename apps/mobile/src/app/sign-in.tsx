import React, { useState } from 'react';
import { KeyboardAvoidingView, Linking, Platform, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';

import { useSession, useSessionStore } from '@/lib/session-context';
import { Colors, FontSizes, Radius, Spacing } from '@/lib/theme';

export default function SignInScreen() {
  const store = useSessionStore();
  const session = useSession();
  const router = useRouter();
  // The marketing site's signup wizard hands off here with ?mode=signup and
  // the business/owner/email the visitor already typed there, so they land
  // straight in signup mode instead of the blank sign-in screen (was a 404
  // to a never-deployed file before this fix -- see WHILE-YOU-SLEPT 2026-09-22).
  const params = useLocalSearchParams<{ mode?: string; business?: string; owner?: string; email?: string; code?: string }>();
  const initialSignup = params.mode === 'signup';
  const [email, setEmail] = useState(typeof params.email === 'string' ? params.email : '');
  const [password, setPassword] = useState('');
  const [devToken, setDevToken] = useState('');
  const [mode, setMode] = useState<'signin' | 'signup' | 'join' | 'dev'>(initialSignup ? 'signup' : params.mode === 'join' ? 'join' : 'signin');
  const [biz, setBiz] = useState({
    businessName: typeof params.business === 'string' ? params.business : '',
    ownerName: typeof params.owner === 'string' ? params.owner : '',
    phone: '',
  });
  // An invite LINK (/sign-in?mode=join&code=…) arrives with the code filled in — nobody should
  // have to paste a 200-character token by hand.
  const [inviteCode, setInviteCode] = useState(typeof params.code === 'string' ? params.code : '');
  const [busy, setBusy] = useState(false);
  const showDev = mode === 'dev';

  async function submit() {
    if (busy) return;
    setBusy(true);
    const ok = mode === 'dev' && devToken.trim()
      ? await store.signInWithToken(devToken.trim())
      : mode === 'signup'
        ? await store.signUpNewBusiness(email.trim(), password, {
            businessName: biz.businessName.trim(), ownerName: biz.ownerName.trim(), phone: biz.phone.trim(),
          })
        : mode === 'join'
          ? await store.joinTeam(email.trim(), password, inviteCode.trim())
          : await store.signIn(email.trim(), password);
    setBusy(false);
    if (ok) router.replace('/home');
  }

  const signupReady =
    mode === 'signup' ? Boolean(biz.businessName.trim() && biz.ownerName.trim() && biz.phone.trim())
    : mode === 'join' ? inviteCode.trim().length > 0
    : true;

  return (
    <KeyboardAvoidingView style={styles.screen} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <View style={styles.card}>
        <Text style={styles.logo}>Payrocket</Text>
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
              autoComplete={mode === 'signin' ? 'current-password' : 'new-password'}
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

        {mode === 'signup' && (
          <>
            <Text style={styles.label}>Business name</Text>
            <TextInput
              value={biz.businessName}
              onChangeText={(t) => setBiz((b) => ({ ...b, businessName: t }))}
              placeholder="Ellison HVAC & Plumbing"
              placeholderTextColor={Colors.gray}
              style={styles.input}
              accessibilityLabel="Business name"
              autoComplete="organization"
            />
            <Text style={styles.label}>Your name</Text>
            <TextInput
              value={biz.ownerName}
              onChangeText={(t) => setBiz((b) => ({ ...b, ownerName: t }))}
              placeholder="Jordan Ellison"
              placeholderTextColor={Colors.gray}
              style={styles.input}
              accessibilityLabel="Your name"
              autoComplete="name"
            />
            <Text style={styles.label}>Phone</Text>
            <TextInput
              value={biz.phone}
              onChangeText={(t) => setBiz((b) => ({ ...b, phone: t }))}
              placeholder="+1 512 555 0100"
              placeholderTextColor={Colors.gray}
              keyboardType="phone-pad"
              style={styles.input}
              accessibilityLabel="Phone"
              autoComplete="tel"
            />
          </>
        )}

        {mode === 'join' && (
          <>
            <Text style={styles.label}>Invite code (your boss texted it to you)</Text>
            <TextInput
              value={inviteCode}
              onChangeText={setInviteCode}
              autoCapitalize="none"
              autoCorrect={false}
              placeholder="eyJhbGciOiJIUzI1NiIs…"
              placeholderTextColor={Colors.gray}
              style={[styles.input, { fontSize: FontSizes.xs }]}
              multiline
              accessibilityLabel="Invite code"
            />
          </>
        )}

        {session.error ? <Text style={styles.error} accessibilityRole="alert" accessibilityLiveRegion="assertive">{session.error}</Text> : null}

        {/* Signup/join are gated on fields the marketing handoff doesn't always
            supply (e.g. phone) -- without this, an incomplete form just left
            the button inert with zero feedback (reported live 2026-09-22). */}
        {mode === 'signup' && !signupReady && (email || biz.businessName || biz.ownerName) && (
          <Text style={styles.hint}>
            {!biz.businessName.trim() ? 'Add a business name to continue.'
              : !biz.ownerName.trim() ? 'Add your name to continue.'
              : 'Add a phone number to continue.'}
          </Text>
        )}
        {mode === 'join' && !signupReady && (
          <Text style={styles.hint}>Add your invite code to continue.</Text>
        )}

        <Pressable style={[styles.button, (busy || !signupReady) && { opacity: 0.6 }]} onPress={submit} disabled={busy || !signupReady} accessibilityRole="button">
          <Text style={styles.buttonText}>
            {busy ? 'Working…' : mode === 'signup' ? 'Create my business' : mode === 'join' ? 'Join the team' : 'Sign in'}
          </Text>
        </Pressable>
        {mode === 'signup' || mode === 'join' ? (
          <Text style={styles.hint}>
            By continuing you agree to the{' '}
            <Text style={styles.legalLink} accessibilityRole="link" onPress={() => void Linking.openURL('https://www.payrocket.ai/terms')}>Terms</Text>
            {' '}and{' '}
            <Text style={styles.legalLink} accessibilityRole="link" onPress={() => void Linking.openURL('https://www.payrocket.ai/privacy')}>Privacy Policy</Text>.
          </Text>
        ) : null}

        {mode === 'signin' && (
          <>
            <Pressable onPress={() => router.push('/forgot-password')} accessibilityRole="button">
              <Text style={styles.devLink}>Forgot password?</Text>
            </Pressable>
            <Pressable onPress={() => setMode('signup')} accessibilityRole="button">
              <Text style={styles.devLink}>New here? Create your business</Text>
            </Pressable>
            <Pressable onPress={() => setMode('join')} accessibilityRole="button">
              <Text style={styles.devLink}>Have an invite code? Join your team</Text>
            </Pressable>
          </>
        )}
        {mode !== 'signin' && (
          <Pressable onPress={() => setMode('signin')} accessibilityRole="button">
            <Text style={styles.devLink}>Back to sign in</Text>
          </Pressable>
        )}
        {mode === 'signin' && __DEV__ && (
          <Pressable onPress={() => setMode('dev')} accessibilityRole="button">
            <Text style={styles.devLink}>Developer: sign in with a token</Text>
          </Pressable>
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
  input: {
    borderWidth: 1, borderColor: Colors.line, borderRadius: Radius.md, paddingHorizontal: Spacing.md,
    paddingVertical: 10, fontSize: FontSizes.base, color: Colors.ink, backgroundColor: Colors.paper,
  },
  error: { marginTop: Spacing.md, color: Colors.danger, fontSize: FontSizes.sm },
  legalLink: { color: Colors.info, textDecorationLine: 'underline' },
  hint: { marginTop: Spacing.sm, color: Colors.slate, fontSize: FontSizes.xs, textAlign: 'center' },
  button: {
    marginTop: Spacing.xl, backgroundColor: Colors.accent, borderRadius: Radius.md,
    paddingVertical: Spacing.md, alignItems: 'center',
  },
  buttonText: { color: Colors.white, fontWeight: '800', fontSize: FontSizes.base },
  devLink: { marginTop: Spacing.lg, textAlign: 'center', color: Colors.info, fontSize: FontSizes.xs, fontWeight: '600' },
});

import React, { useEffect, useState } from 'react';
import { KeyboardAvoidingView, Linking, Platform, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';

import { useSession, useSessionStore } from '@/lib/session-context';
import { Colors, FontSizes, Radius, Spacing } from '@/lib/theme';

/** Where the confirmation email's link returns to: this screen, which finishes the sign-in from the URL fragment. */
function confirmRedirect(): string {
  if (Platform.OS === 'web' && typeof window !== 'undefined') return `${window.location.origin}/sign-in`;
  return 'https://app.payrocket.ai/sign-in';
}

export default function SignInScreen() {
  const store = useSessionStore();
  const session = useSession();
  const router = useRouter();
  // The marketing site's signup wizard hands off here with ?mode=signup and
  // the business/owner/email the visitor already typed there, so they land
  // straight in signup mode instead of the blank sign-in screen (was a 404
  // to a never-deployed file before this fix -- see WHILE-YOU-SLEPT 2026-09-22).
  const params = useLocalSearchParams<{ mode?: string; business?: string; owner?: string; email?: string; code?: string; trade?: string }>();
  const initialSignup = params.mode === 'signup';
  // Kapil, Oct 1: arriving from the wizard and being asked for email again on what looked like a second signup
  // form was "very confusing". When the wizard already has the business, owner and email, this screen is just
  // "finish setting up": a password and a phone, with everything else shown as settled (and editable on request).
  const str = (v: unknown) => (typeof v === 'string' ? v : '');
  const handoff = initialSignup && Boolean(str(params.business).trim() && str(params.owner).trim() && str(params.email).trim());
  const [editDetails, setEditDetails] = useState(false);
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
  const [resent, setResent] = useState<'idle' | 'sent' | 'failed'>('idle');
  const showDev = mode === 'dev';

  // Email confirmation (Kapil, Oct 2): the link in the email lands here with the session in the fragment. Finish
  // signing in from it (the business is created from the details saved at signup), then wipe the tokens from the
  // address bar and history.
  useEffect(() => {
    if (Platform.OS !== 'web' || typeof window === 'undefined') return;
    const hash = window.location.hash ?? '';
    if (!/access_token=/.test(hash)) return;
    window.history.replaceState(null, '', window.location.pathname);
    setBusy(true);
    void store.completeFromRedirect(hash).then((ok) => { setBusy(false); if (ok) router.replace('/home'); });
  }, [store, router]);

  async function submit() {
    if (busy) return;
    setBusy(true);
    const ok = mode === 'dev' && devToken.trim()
      ? await store.signInWithToken(devToken.trim())
      : mode === 'signup'
        ? await store.signUpNewBusiness(email.trim(), password, {
            businessName: biz.businessName.trim(), ownerName: biz.ownerName.trim(), phone: biz.phone.trim(),
            trade: str(params.trade) || undefined,
          }, { redirectTo: confirmRedirect() })
        : mode === 'join'
          ? await store.joinTeam(email.trim(), password, inviteCode.trim())
          : await store.signIn(email.trim(), password);
    setBusy(false);
    if (ok) router.replace('/home');
  }

  const signupReady =
    mode === 'signup' ? Boolean(email.trim() && password.length >= 8 && biz.businessName.trim() && biz.ownerName.trim() && biz.phone.trim())
    : mode === 'join' ? inviteCode.trim().length > 0
    : true;

  if (session.awaitingConfirmation) {
    const sentTo = session.awaitingConfirmation;
    return (
      <View style={styles.screen}>
        <View style={styles.card}>
          <Text style={styles.logo}>Payrocket</Text>
          <Text style={styles.finishTitle}>Check your email</Text>
          <Text style={styles.tagline}>
            We sent a link to <Text style={{ fontWeight: '800', color: Colors.ink }}>{sentTo}</Text>.{'\n'}
            Tap it to confirm it's you{biz.businessName.trim() ? ` and open ${biz.businessName.trim()}` : ''} — your details are saved.
          </Text>
          <Pressable
            style={[styles.button, { marginTop: Spacing.md }]}
            accessibilityRole="button"
            onPress={async () => setResent((await store.resendConfirmation(sentTo, { redirectTo: confirmRedirect() })) ? 'sent' : 'failed')}
          >
            <Text style={styles.buttonText}>Send it again</Text>
          </Pressable>
          {resent !== 'idle' ? (
            <Text style={styles.hint} accessibilityLiveRegion="polite">
              {resent === 'sent' ? 'Sent. Check spam if it isn’t there in a minute.' : 'Couldn’t send just now — wait a minute and try again.'}
            </Text>
          ) : null}
          <Pressable onPress={() => { store.dismissConfirmation(); setResent('idle'); setEditDetails(true); }} accessibilityRole="button">
            <Text style={styles.devLink}>Wrong email? Start again</Text>
          </Pressable>
          <Pressable onPress={() => { store.dismissConfirmation(); setMode('signin'); }} accessibilityRole="button">
            <Text style={styles.devLink}>Already confirmed? Sign in</Text>
          </Pressable>
        </View>
      </View>
    );
  }

  return (
    <KeyboardAvoidingView style={styles.screen} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <View style={styles.card}>
        <Text style={styles.logo}>Payrocket</Text>
        {handoff && mode === 'signup' && !editDetails ? (
          <>
            <Text style={styles.finishTitle}>Finish setting up {biz.businessName.trim()}</Text>
            <Text style={styles.tagline}>Last step — choose a password and add your mobile number.</Text>
            <View style={styles.summary}>
              {/* the full address, never truncated: a look-alike domain hidden by an ellipsis is how a pre-made
                  account gets handed to someone (r5 M3) */}
              <Text style={styles.summaryLine}>{biz.ownerName.trim()}{'\n'}{email.trim()}</Text>
              <Pressable onPress={() => setEditDetails(true)} accessibilityRole="button" hitSlop={8}>
                <Text style={styles.summaryEdit}>Edit</Text>
              </Pressable>
            </View>
            <Text style={styles.label}>Create a password</Text>
            <TextInput
              value={password}
              onChangeText={setPassword}
              secureTextEntry
              autoFocus
              autoComplete="new-password"
              placeholder="At least 8 characters"
              placeholderTextColor={Colors.gray}
              style={styles.input}
              accessibilityLabel="Create a password"
            />
            <Text style={styles.label}>Mobile number</Text>
            <TextInput
              value={biz.phone}
              onChangeText={(t) => setBiz((b) => ({ ...b, phone: t }))}
              placeholder="+1 512 555 0100"
              placeholderTextColor={Colors.gray}
              keyboardType="phone-pad"
              style={styles.input}
              accessibilityLabel="Mobile number"
              autoComplete="tel"
              onSubmitEditing={submit}
            />
            <Text style={styles.fieldHint}>For job alerts and your sign-in. We never share it.</Text>
          </>
        ) : (
          <Text style={styles.tagline}>The operating system for your field business</Text>
        )}

        {handoff && mode === 'signup' && !editDetails ? null : !showDev ? (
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

        {mode === 'signup' && !(handoff && !editDetails) && (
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
        {mode === 'signup' && !signupReady && !(handoff && !editDetails) && (email || biz.businessName || biz.ownerName) && (
          <Text style={styles.hint}>
            {!email.trim() ? 'Add your email to continue.'
              : password.length < 8 ? 'Choose a password of at least 8 characters.'
              : !biz.businessName.trim() ? 'Add a business name to continue.'
              : !biz.ownerName.trim() ? 'Add your name to continue.'
              : 'Add a phone number to continue.'}
          </Text>
        )}
        {mode === 'join' && !signupReady && (
          <Text style={styles.hint}>Add your invite code to continue.</Text>
        )}

        <Pressable style={[styles.button, (busy || !signupReady) && { opacity: 0.6 }]} onPress={submit} disabled={busy || !signupReady} accessibilityRole="button">
          <Text style={styles.buttonText}>
            {busy ? 'Working…' : mode === 'signup' ? (handoff ? 'Open my account' : 'Create my business') : mode === 'join' ? 'Join the team' : 'Sign in'}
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
            {/* Kapil, Oct 2: one tap into the sample business — the password stays on the server (/api/demo-login) */}
            <Pressable
              style={[styles.demoBtn, busy && { opacity: 0.6 }]}
              disabled={busy}
              accessibilityRole="button"
              onPress={async () => {
                setBusy(true);
                const ok = await store.signInWithDemo(Platform.OS === 'web' ? '/api/demo-login' : 'https://app.payrocket.ai/api/demo-login');
                setBusy(false);
                if (ok) router.replace('/home');
              }}
            >
              <Text style={styles.demoBtnText}>Explore the demo shop →</Text>
              <Text style={styles.demoBtnSub}>Bansal HVAC & Plumbing · sample data, no sign-up</Text>
            </Pressable>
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
            <Text style={styles.devLink}>{handoff ? 'Already have an account? Sign in' : 'Back to sign in'}</Text>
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
  finishTitle: { fontSize: FontSizes.lg, fontWeight: '900', color: Colors.ink, textAlign: 'center', marginTop: Spacing.md },
  summary: { flexDirection: 'row', alignItems: 'center', gap: Spacing.sm, backgroundColor: Colors.paper, borderRadius: Radius.md, paddingHorizontal: Spacing.md, paddingVertical: 10, marginBottom: Spacing.sm },
  summaryLine: { flex: 1, fontSize: FontSizes.sm, color: Colors.ink, fontWeight: '600' },
  summaryEdit: { color: Colors.info, fontWeight: '700', fontSize: FontSizes.xs },
  fieldHint: { marginTop: 4, color: Colors.slate, fontSize: FontSizes.xs },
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
  demoBtn: { marginTop: Spacing.md, borderWidth: 1.5, borderColor: Colors.navy, borderRadius: Radius.md, paddingVertical: Spacing.sm, alignItems: 'center' },
  demoBtnText: { color: Colors.navy, fontWeight: '800', fontSize: FontSizes.base },
  demoBtnSub: { color: Colors.slate, fontSize: FontSizes.xs, marginTop: 2 },
  devLink: { marginTop: Spacing.lg, textAlign: 'center', color: Colors.info, fontSize: FontSizes.xs, fontWeight: '600' },
});

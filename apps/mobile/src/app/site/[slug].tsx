/**
 * The customer-facing public website -- /site/[slug], no login, no session.
 * Content comes from the site-public Edge Function (service-role read, gated on site_published -- same trust model
 * as the customer share pages at /s/[code]); the "Request service" form posts to lead-intake with this slug and
 * lands as a real lead in the shop's inbox. Live request 2026-09-22: "every tenant should be able to build their
 * website." Oct 1 (Kapil: "very bland … no logo"): the page itself is now components/BusinessSite.tsx, shared with
 * the editor's live preview; this file keeps the load, the request form and its spam defenses.
 */
import Ionicons from '@expo/vector-icons/Ionicons';
import { useLocalSearchParams, useRouter } from 'expo-router';
import React, { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';

import { SUPABASE_URL, TURNSTILE_SITE_KEY } from '@/lib/config';
import { Turnstile } from '@/components/Turnstile';
import { BusinessSite, type SiteData } from '@/components/BusinessSite';
import { useSession } from '@/lib/session-context';
import { Colors, FontSizes, Radius, Spacing } from '@/lib/theme';

export type { BusinessHours, BusinessHoursDay, SiteReview, SocialLink } from '@/components/BusinessSite';
type PublicSite = SiteData;

function Chip({ label, selected, onPress, brandColor }: { label: string; selected: boolean; onPress: () => void; brandColor: string }) {
  return (
    <Pressable onPress={onPress} style={[styles.tradeChip, selected && { backgroundColor: brandColor, borderColor: brandColor }]} accessibilityRole="radio" accessibilityState={{ selected }}>
      <Text style={[styles.tradeChipText, selected && styles.tradeChipTextSelected]}>{label}</Text>
    </Pressable>
  );
}

export default function PublicBusinessSiteScreen() {
  const { slug } = useLocalSearchParams<{ slug: string }>();
  const [site, setSite] = useState<PublicSite | null>(null);
  const [notFound, setNotFound] = useState(false);
  const session = useSession();
  const router = useRouter();
  const [loadError, setLoadError] = useState<string | null>(null);

  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [address, setAddress] = useState('');
  const [trade, setTrade] = useState('');
  const [message, setMessage] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [submitting, setSubmitting] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [company, setCompany] = useState(''); // honeypot — people never see it; bots fill it
  const [humanToken, setHumanToken] = useState('');
  const [humanCheckFailed, setHumanCheckFailed] = useState(false);

  const load = useCallback(async () => {
    if (!slug) return;
    try {
      const res = await fetch(`${SUPABASE_URL.replace(/\/+$/, '')}/functions/v1/site-public/${encodeURIComponent(slug)}`, {
        headers: { accept: 'application/json' },
      });
      if (res.status === 404) { setNotFound(true); return; }
      const body = await res.json().catch(() => null);
      if (!res.ok || !body?.ok) { setLoadError("Couldn't load this page — try again in a moment."); return; }
      setSite(body.site as PublicSite);
    } catch {
      setLoadError("Couldn't reach the server. Check your connection and try again.");
    }
  }, [slug]);

  useEffect(() => { void load(); }, [load]);

  async function handleSubmit() {
    if (!site || submitting) return;
    const nextErrors: Record<string, string> = {};
    if (!name.trim()) nextErrors.name = 'Enter your name.';
    if (!phone.trim()) nextErrors.phone = 'Enter a phone number so they can reach you.';
    if (!address.trim()) nextErrors.address = 'Enter the service address.';
    // Only ask for a service when the business lists some — a site with none must still take requests.
    if (site.services.length > 0 && !trade) nextErrors.trade = 'Select what you need help with.';
    if (TURNSTILE_SITE_KEY && !humanToken && !humanCheckFailed) nextErrors.human = 'One moment — confirming you are a person.';
    setErrors(nextErrors);
    if (Object.keys(nextErrors).length > 0) return;

    setSubmitting(true);
    setSubmitError(null);
    try {
      const res = await fetch(`${SUPABASE_URL.replace(/\/+$/, '')}/functions/v1/lead-intake`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ slug: site.slug, name: name.trim(), phone: phone.trim(), address: address.trim(), trade, message: message.trim(), company, turnstileToken: humanToken || undefined }),
      });
      const body = await res.json().catch(() => ({}) as { error?: string });
      if (!res.ok) { setSubmitError(body.error ?? "That didn't go through — try again."); setSubmitting(false); return; }
      setSubmitted(true);
    } catch {
      setSubmitError("Couldn't reach the server. Check your connection and try again.");
    }
    setSubmitting(false);
  }

  if (notFound) {
    return (
      <View style={styles.notFoundWrap}>
        <Ionicons name="globe-outline" size={40} color={Colors.gray} />
        <Text style={styles.notFoundTitle}>This page isn't available</Text>
        <Text style={styles.notFoundBody}>This business hasn't published a site at this address.</Text>
        {session.status === 'signed_in' && session.actor?.role === 'owner' ? (
          // The owner hitting their own unpublished site got the same dead end as a stranger (Kapil, Sep 23).
          <Pressable onPress={() => router.push('/website' as never)} accessibilityRole="button" style={styles.ownerHint}>
            <Text style={styles.ownerHintText}>Is this your site? It isn't published yet — open Website and switch on Published.</Text>
          </Pressable>
        ) : null}
      </View>
    );
  }
  if (loadError) {
    return (
      <View style={styles.notFoundWrap}>
        <Ionicons name="warning-outline" size={40} color={Colors.gray} />
        <Text style={styles.notFoundTitle}>Something went wrong</Text>
        <Text style={styles.notFoundBody}>{loadError}</Text>
      </View>
    );
  }
  if (!site) {
    return (
      <View style={styles.notFoundWrap}>
        <ActivityIndicator color={Colors.accent} />
      </View>
    );
  }

  const brand = site.brandColor;
  const accent = site.accentColor;

  const form = submitted ? (
    <View style={styles.successWrap}>
      <Ionicons name="checkmark-circle" size={44} color={Colors.success} />
      <Text style={styles.successTitle}>Request sent!</Text>
      <Text style={styles.successBody}>Thanks, {name.split(' ')[0]}. {site.businessName} will reach out to you at {phone} shortly.</Text>
    </View>
  ) : (
    <View>
      <Text style={styles.formTitle}>Tell us what you need</Text>

      <Text style={styles.fieldLabel}>Your name</Text>
      <TextInput value={name} onChangeText={setName} style={[styles.input, errors.name && styles.inputError]} placeholder="Jane Smith" placeholderTextColor={Colors.gray} autoComplete="name" />
      {errors.name ? <Text style={styles.errorText}>{errors.name}</Text> : null}

      <Text style={styles.fieldLabel}>Phone number</Text>
      <TextInput value={phone} onChangeText={setPhone} style={[styles.input, errors.phone && styles.inputError]} placeholder="(512) 555-0100" placeholderTextColor={Colors.gray} keyboardType="phone-pad" autoComplete="tel" />
      {errors.phone ? <Text style={styles.errorText}>{errors.phone}</Text> : null}

      <Text style={styles.fieldLabel}>Service address</Text>
      <TextInput value={address} onChangeText={setAddress} style={[styles.input, errors.address && styles.inputError]} placeholder="123 Main St, Austin, TX" placeholderTextColor={Colors.gray} autoComplete="street-address" />
      {errors.address ? <Text style={styles.errorText}>{errors.address}</Text> : null}

      {site.services.length > 0 && (
        <>
          <Text style={styles.fieldLabel}>What do you need help with?</Text>
          <View style={styles.chipRow} accessibilityRole="radiogroup">
            {site.services.map((sv) => (
              <Chip key={sv} label={sv} selected={trade === sv} onPress={() => setTrade(sv)} brandColor={brand} />
            ))}
          </View>
          {errors.trade ? <Text style={styles.errorText}>{errors.trade}</Text> : null}
        </>
      )}

      <Text style={styles.fieldLabel}>Details (optional)</Text>
      <TextInput value={message} onChangeText={setMessage} style={[styles.input, styles.multilineInput]} placeholder="Describe the issue…" placeholderTextColor={Colors.gray} multiline numberOfLines={3} />

      {/* Honeypot: off-screen, unfocusable, unannounced. A filled value makes lead-intake drop the request silently. */}
      <View style={styles.honeypot} aria-hidden importantForAccessibility="no-hide-descendants">
        <TextInput value={company} onChangeText={setCompany} {...({ tabIndex: -1, autoComplete: 'off' } as object)} accessibilityElementsHidden />
      </View>
      <Turnstile siteKey={TURNSTILE_SITE_KEY} onToken={(t) => { setHumanToken(t); if (t) setErrors((e) => ({ ...e, human: '' })); }} onError={() => setHumanCheckFailed(true)} />
      {errors.human ? <Text style={styles.errorText}>{errors.human}</Text> : null}

      {submitError ? <Text style={[styles.errorText, { marginTop: Spacing.sm }]}>{submitError}</Text> : null}
      <Pressable style={[styles.submitBtn, { backgroundColor: accent, opacity: submitting ? 0.7 : 1 }]} onPress={handleSubmit} disabled={submitting} accessibilityRole="button">
        <Text style={styles.submitBtnText}>{submitting ? 'Sending…' : 'Request service'}</Text>
      </Pressable>
      <Text style={styles.formNote}>We'll call or text you back. No spam, ever.</Text>
    </View>
  );

  return <BusinessSite site={site} form={form} />;
}

const styles = StyleSheet.create({
  honeypot: { position: 'absolute', left: -10000, top: 0, width: 1, height: 1, overflow: 'hidden', opacity: 0 },
  notFoundWrap: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: Spacing.xxl, gap: Spacing.sm, minHeight: 400, backgroundColor: Colors.paper },
  notFoundTitle: { fontSize: FontSizes.lg, fontWeight: '800', color: Colors.ink, marginTop: Spacing.sm },
  notFoundBody: { fontSize: FontSizes.sm, color: Colors.slate, textAlign: 'center' },
  ownerHint: { marginTop: Spacing.md, backgroundColor: Colors.navy, borderRadius: Radius.md, paddingVertical: Spacing.md, paddingHorizontal: Spacing.lg, maxWidth: 420 },
  ownerHintText: { color: Colors.white, fontWeight: '700', fontSize: FontSizes.sm, textAlign: 'center' },

  successWrap: { alignItems: 'center', paddingVertical: Spacing.xl, gap: Spacing.sm },
  successTitle: { fontSize: FontSizes.lg, fontWeight: '800', color: '#16213A' },
  successBody: { fontSize: FontSizes.sm, color: '#5A6478', textAlign: 'center' },

  formTitle: { fontSize: 20, fontWeight: '900', color: '#16213A', marginBottom: 4 },
  fieldLabel: { fontSize: 13, fontWeight: '700', color: '#16213A', marginTop: Spacing.md, marginBottom: 6 },
  input: { borderWidth: 1, borderColor: '#D9D4C8', borderRadius: 10, paddingHorizontal: Spacing.md, paddingVertical: 12, fontSize: 15, color: '#16213A', backgroundColor: '#FFFFFF' },
  inputError: { borderColor: '#C2410C' },
  multilineInput: { minHeight: 88, textAlignVertical: 'top' },
  errorText: { color: '#C2410C', fontSize: 12, marginTop: 4 },
  chipRow: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.xs },
  tradeChip: { paddingHorizontal: Spacing.md, paddingVertical: 9, borderRadius: 999, borderWidth: 1, borderColor: '#D9D4C8', backgroundColor: '#FFFFFF' },
  tradeChipText: { fontSize: 13, fontWeight: '700', color: '#5A6478' },
  tradeChipTextSelected: { color: '#FFFFFF' },
  submitBtn: { marginTop: Spacing.lg, borderRadius: 999, paddingVertical: 15, alignItems: 'center' },
  submitBtnText: { color: '#FFFFFF', fontWeight: '800', fontSize: 16 },
  formNote: { fontSize: 12, color: '#5A6478', textAlign: 'center', marginTop: 10 },
});

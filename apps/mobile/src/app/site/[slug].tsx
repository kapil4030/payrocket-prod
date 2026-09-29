/**
 * The customer-facing public website -- /site/[slug], no login, no session.
 * Ported from the prototype's site/[slug].tsx onto the real backend: content
 * comes from the site-public Edge Function (service-role read, gated on
 * site_published -- same trust model as the customer share pages at
 * /s/[code]), and the "Request service" form posts to lead-intake with this
 * slug, landing as a real lead in the shop's inbox. Live request 2026-09-22:
 * "every tenant should be able to build their website."
 */
import Ionicons from '@expo/vector-icons/Ionicons';
import { useLocalSearchParams, useRouter } from 'expo-router';
import React, { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Linking, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';

import { SUPABASE_URL, TURNSTILE_SITE_KEY } from '@/lib/config';
import { Turnstile } from '@/components/Turnstile';
import { useSession } from '@/lib/session-context';
import { Colors, FontSizes, Radius, Spacing } from '@/lib/theme';

const MaxContentWidth = 640;

export interface BusinessHoursDay { open: string; close: string; closed?: boolean }
export type BusinessHours = Record<string, BusinessHoursDay>;
export interface SocialLink { platform: string; url: string }
/** O23: an owner-entered testimonial. `city` is optional. */
export interface SiteReview { name: string; stars: number; text: string; city?: string }

interface PublicSite {
  slug: string;
  businessName: string;
  tagline: string;
  about: string;
  phone: string;
  serviceArea: string;
  services: string[];
  logo: string;
  brandColor: string;
  accentColor: string;
  businessHours: BusinessHours;
  socialLinks: SocialLink[];
  /** O23 (0030): reviews/license/financing — rendered only when the owner has filled them in. */
  reviews: SiteReview[];
  license: string;
  financingEnabled: boolean;
}

type IconName = keyof typeof Ionicons.glyphMap;

const SERVICE_DETAIL: Record<string, { icon: IconName; blurb: string; items: string[] }> = {
  HVAC: {
    icon: 'snow-outline',
    blurb: 'Keep your home comfortable year-round with fast, reliable heating and cooling.',
    items: ['Same-day AC & furnace repair', 'New system installs & replacements', 'Tune-ups & seasonal maintenance', 'Thermostats & indoor air quality'],
  },
  Plumbing: {
    icon: 'water-outline',
    blurb: 'Leaks, clogs, water heaters, and remodels — done right the first time.',
    items: ['Leak detection & pipe repair', 'Water heater install & service', 'Drain cleaning & unclogging', 'Fixture & shut-off replacement'],
  },
  Electrical: {
    icon: 'flash-outline',
    blurb: 'Safe, code-compliant electrical work from outlets to panel upgrades.',
    items: ['Panel upgrades & rewiring', 'Outlet, switch & fixture install', 'EV charger installation', 'Troubleshooting & safety checks'],
  },
  General: {
    icon: 'construct-outline',
    blurb: 'Handyman and general repairs to keep your property in great shape.',
    items: ['Repairs & installations', 'Maintenance & tune-ups', 'Inspections & estimates', 'Seasonal servicing'],
  },
};
function serviceDetail(trade: string) {
  return SERVICE_DETAIL[trade] ?? {
    icon: 'build-outline' as IconName,
    blurb: `Professional ${trade.toLowerCase()} service you can count on.`,
    items: ['Repairs & installs', 'Upfront pricing', 'Licensed technicians', 'Same-day availability'],
  };
}

const WHY_US: { icon: IconName; title: string; body: string }[] = [
  { icon: 'pricetag-outline', title: 'Upfront pricing', body: 'You approve the price before any work begins — never a surprise bill.' },
  { icon: 'ribbon-outline', title: 'Licensed techs', body: 'Background-checked, licensed, and insured pros on every job.' },
  { icon: 'card-outline', title: 'Flexible payments', body: 'Pay by card or bank, or split it into monthly payments.' },
  { icon: 'time-outline', title: 'Same-day service', body: 'Fast scheduling with real-time updates on arrival.' },
];

const SOCIAL_ICON: Record<string, IconName> = {
  Instagram: 'logo-instagram', Facebook: 'logo-facebook', Google: 'logo-google', Yelp: 'star', X: 'logo-twitter',
  TikTok: 'logo-tiktok', YouTube: 'logo-youtube',
};

const DAY_ORDER = [1, 2, 3, 4, 5, 6, 0];
const DAY_NAMES: Record<number, string> = { 0: 'Sun', 1: 'Mon', 2: 'Tue', 3: 'Wed', 4: 'Thu', 5: 'Fri', 6: 'Sat' };

function Chip({ label, selected, onPress, brandColor }: { label: string; selected: boolean; onPress: () => void; brandColor: string }) {
  return (
    <Pressable onPress={onPress} style={[styles.tradeChip, selected && { backgroundColor: brandColor, borderColor: brandColor }]}>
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
  const todayDow = new Date().getDay();
  const hasHours = Object.keys(site.businessHours ?? {}).length > 0;
  const todayH = site.businessHours?.[String(todayDow)];

  return (
    <ScrollView style={styles.safe} contentContainerStyle={styles.scrollContent}>
      {/* HERO */}
      <View style={[styles.hero, { backgroundColor: brand }]}>
        <View style={styles.heroInner}>
          {site.logo ? (
            <View style={styles.logoBadge}><Text style={styles.logoBadgeText}>{site.logo}</Text></View>
          ) : null}
          <Text style={styles.heroName}>{site.businessName}</Text>
          {site.tagline ? <Text style={styles.heroTagline}>{site.tagline}</Text> : null}

          {site.phone ? (
            <Pressable style={styles.callBtn} onPress={() => Linking.openURL(`tel:${site.phone}`)}>
              <Ionicons name="call" size={16} color={brand} />
              <Text style={[styles.callBtnText, { color: brand }]}>Call {site.phone}</Text>
            </Pressable>
          ) : null}

          <View style={styles.heroTrust}>
            {['Licensed & insured', 'Upfront pricing', 'Same-day service'].map((tItem) => (
              <View key={tItem} style={styles.heroTrustItem}>
                <Ionicons name="checkmark-circle" size={13} color={accent} />
                <Text style={styles.heroTrustText}>{tItem}</Text>
              </View>
            ))}
          </View>
        </View>
      </View>

      <View style={styles.centerWrap}>
        <View style={styles.content}>
          {site.about ? (
            <>
              <Text style={styles.sectionEyebrow}>About us</Text>
              <Text style={styles.about}>{site.about}</Text>
            </>
          ) : null}

          {site.services.length > 0 && (
            <>
              <Text style={[styles.sectionEyebrow, { marginTop: Spacing.xl }]}>What we do</Text>
              <Text style={styles.sectionTitle}>Services</Text>
              <View style={styles.serviceList}>
                {site.services.map((sv) => {
                  const d = serviceDetail(sv);
                  return (
                    <View key={sv} style={styles.serviceCard}>
                      <View style={[styles.serviceIcon, { backgroundColor: brand + '14' }]}>
                        <Ionicons name={d.icon} size={22} color={brand} />
                      </View>
                      <Text style={styles.serviceTitle}>{sv}</Text>
                      <Text style={styles.serviceBlurb}>{d.blurb}</Text>
                      {d.items.map((it) => (
                        <View key={it} style={styles.serviceItemRow}>
                          <Ionicons name="checkmark" size={14} color={accent} />
                          <Text style={styles.serviceItemText}>{it}</Text>
                        </View>
                      ))}
                    </View>
                  );
                })}
              </View>
            </>
          )}

          {hasHours && (
            <>
              <Text style={[styles.sectionEyebrow, { marginTop: Spacing.xl }]}>Hours</Text>
              <Text style={styles.sectionTitle}>{todayH && !todayH.closed ? `Open today · ${todayH.open}–${todayH.close}` : 'Closed today'}</Text>
              <View style={styles.hoursList}>
                {DAY_ORDER.map((d) => {
                  const h = site.businessHours[String(d)];
                  const isToday = d === todayDow;
                  return (
                    <View key={d} style={styles.hoursListRow}>
                      <Text style={[styles.hoursListDay, isToday && { fontWeight: '800', color: brand }]}>{DAY_NAMES[d]}</Text>
                      <Text style={[styles.hoursListVal, isToday && { fontWeight: '800', color: brand }]}>{h && !h.closed ? `${h.open} – ${h.close}` : 'Closed'}</Text>
                    </View>
                  );
                })}
              </View>
            </>
          )}

          <Text style={[styles.sectionEyebrow, { marginTop: Spacing.xl }]}>Why homeowners choose us</Text>
          <Text style={styles.sectionTitle}>No surprises. Just good work.</Text>
          <View style={styles.whyGrid}>
            {WHY_US.map((w) => (
              <View key={w.title} style={styles.whyItem}>
                <View style={[styles.whyIcon, { backgroundColor: brand + '12' }]}>
                  <Ionicons name={w.icon} size={18} color={brand} />
                </View>
                <Text style={styles.whyTitle}>{w.title}</Text>
                <Text style={styles.whyBody}>{w.body}</Text>
              </View>
            ))}
          </View>

          {site.reviews.length > 0 && (
            <>
              <Text style={[styles.sectionEyebrow, { marginTop: Spacing.xl }]}>What customers say</Text>
              <Text style={styles.sectionTitle}>Reviews</Text>
              <View style={styles.reviewList}>
                {site.reviews.map((r, i) => (
                  <View key={i} style={styles.reviewCard}>
                    <View style={styles.reviewStars}>
                      {Array.from({ length: 5 }).map((_, s) => (
                        <Ionicons key={s} name={s < r.stars ? 'star' : 'star-outline'} size={14} color={accent} />
                      ))}
                    </View>
                    <Text style={styles.reviewText}>"{r.text}"</Text>
                    <Text style={styles.reviewAuthor}>{r.name}{r.city ? ` · ${r.city}` : ''}</Text>
                  </View>
                ))}
              </View>
            </>
          )}

          {site.financingEnabled ? (
            <View style={[styles.financingStrip, { borderColor: brand }]}>
              <Ionicons name="card-outline" size={18} color={brand} />
              <Text style={[styles.financingText, { color: brand }]}>Ask us about monthly payments — flexible financing available.</Text>
            </View>
          ) : null}

          {site.serviceArea ? (
            <View style={styles.areaRow}>
              <Ionicons name="location-outline" size={16} color={Colors.slate} />
              <Text style={styles.areaText}>Serving {site.serviceArea}</Text>
            </View>
          ) : null}

          <View style={styles.divider} />

          {submitted ? (
            <View style={styles.successWrap}>
              <Ionicons name="checkmark-circle" size={44} color={Colors.success} />
              <Text style={styles.successTitle}>Request sent!</Text>
              <Text style={styles.successBody}>Thanks, {name.split(' ')[0]}. {site.businessName} will reach out to you at {phone} shortly.</Text>
            </View>
          ) : (
            <>
              <Text style={styles.sectionEyebrow}>Get in touch</Text>
              <Text style={styles.formTitle}>Request Service</Text>
              <Text style={styles.formSubtitle}>Tell us what's going on and we'll follow up fast.</Text>

              <Text style={styles.fieldLabel}>Your name</Text>
              <TextInput value={name} onChangeText={setName} style={[styles.input, errors.name && styles.inputError]} placeholder="Jane Smith" placeholderTextColor={Colors.gray} />
              {errors.name ? <Text style={styles.errorText}>{errors.name}</Text> : null}

              <Text style={styles.fieldLabel}>Phone number</Text>
              <TextInput value={phone} onChangeText={setPhone} style={[styles.input, errors.phone && styles.inputError]} placeholder="(512) 555-0100" placeholderTextColor={Colors.gray} keyboardType="phone-pad" />
              {errors.phone ? <Text style={styles.errorText}>{errors.phone}</Text> : null}

              <Text style={styles.fieldLabel}>Service address</Text>
              <TextInput value={address} onChangeText={setAddress} style={[styles.input, errors.address && styles.inputError]} placeholder="123 Main St, Austin, TX" placeholderTextColor={Colors.gray} />
              {errors.address ? <Text style={styles.errorText}>{errors.address}</Text> : null}

              {site.services.length > 0 && (
                <>
                  <Text style={styles.fieldLabel}>What do you need help with?</Text>
                  {errors.trade ? <Text style={styles.errorText}>{errors.trade}</Text> : null}
                  <View style={styles.chipRow}>
                    {site.services.map((sv) => (
                      <Chip key={sv} label={sv} selected={trade === sv} onPress={() => setTrade(sv)} brandColor={brand} />
                    ))}
                  </View>
                </>
              )}

              <Text style={styles.fieldLabel}>Details (optional)</Text>
              <TextInput value={message} onChangeText={setMessage} style={[styles.input, styles.multilineInput]} placeholder="Describe the issue..." placeholderTextColor={Colors.gray} multiline numberOfLines={3} />

              {/* Honeypot: off-screen, unfocusable, unannounced. A filled value makes lead-intake drop the request silently. */}
              <View style={styles.honeypot} aria-hidden importantForAccessibility="no-hide-descendants">
                <TextInput value={company} onChangeText={setCompany} {...({ tabIndex: -1, autoComplete: 'off' } as object)} accessibilityElementsHidden />
              </View>
              <Turnstile siteKey={TURNSTILE_SITE_KEY} onToken={(t) => { setHumanToken(t); if (t) setErrors((e) => ({ ...e, human: '' })); }} onError={() => setHumanCheckFailed(true)} />
              {errors.human ? <Text style={styles.errorText}>{errors.human}</Text> : null}

              {submitError ? <Text style={[styles.errorText, { marginTop: Spacing.sm }]}>{submitError}</Text> : null}
              <Pressable style={[styles.submitBtn, { backgroundColor: accent, opacity: submitting ? 0.7 : 1 }]} onPress={handleSubmit} disabled={submitting}>
                <Text style={styles.submitBtnText}>{submitting ? 'Sending…' : 'Request Service'}</Text>
              </Pressable>
            </>
          )}

          <View style={styles.footer}>
            {site.socialLinks.length > 0 ? (
              <View style={styles.socialRow}>
                {site.socialLinks.map((l) => (
                  <Pressable key={l.platform} style={styles.socialBtn} onPress={() => l.url && Linking.openURL(l.url)} accessibilityLabel={l.platform}>
                    <Ionicons name={SOCIAL_ICON[l.platform] ?? 'globe-outline'} size={18} color={Colors.slate} />
                  </Pressable>
                ))}
              </View>
            ) : null}
            <Text style={styles.footerContact}>{[site.phone, site.serviceArea].filter(Boolean).join(' · ')}</Text>
            {site.license ? <Text style={styles.footerLicense}>{site.license}</Text> : null}
            <Text style={styles.poweredBy}>Powered by Payrocket</Text>
          </View>
        </View>
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  honeypot: { position: 'absolute', left: -10000, top: 0, width: 1, height: 1, overflow: 'hidden', opacity: 0 },
  safe: { flex: 1, backgroundColor: Colors.paper },
  scrollContent: { flexGrow: 1 },
  notFoundWrap: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: Spacing.xxl, gap: Spacing.sm, minHeight: 400 },
  notFoundTitle: { fontSize: FontSizes.lg, fontWeight: '800', color: Colors.ink, marginTop: Spacing.sm },
  notFoundBody: { fontSize: FontSizes.sm, color: Colors.slate, textAlign: 'center' },
  ownerHint: { marginTop: Spacing.md, backgroundColor: Colors.navy, borderRadius: Radius.md, paddingVertical: Spacing.md, paddingHorizontal: Spacing.lg, maxWidth: 420 },
  ownerHintText: { color: Colors.white, fontWeight: '700', fontSize: FontSizes.sm, textAlign: 'center' },

  hero: { paddingTop: Spacing.xxl, paddingBottom: Spacing.xxl, alignItems: 'center', paddingHorizontal: Spacing.lg },
  heroInner: { width: '100%', maxWidth: MaxContentWidth, alignItems: 'center' },
  logoBadge: { width: 56, height: 56, borderRadius: Radius.lg, backgroundColor: 'rgba(255,255,255,0.15)', alignItems: 'center', justifyContent: 'center', marginBottom: Spacing.md },
  logoBadgeText: { fontSize: 28 },
  heroName: { fontSize: FontSizes.xxl, fontWeight: '900', color: Colors.white, textAlign: 'center' },
  heroTagline: { fontSize: FontSizes.base, color: 'rgba(255,255,255,0.85)', textAlign: 'center', marginTop: Spacing.xs },
  callBtn: { flexDirection: 'row', alignItems: 'center', gap: Spacing.xs, backgroundColor: Colors.white, borderRadius: Radius.pill, paddingHorizontal: Spacing.lg, paddingVertical: Spacing.sm, marginTop: Spacing.lg },
  callBtnText: { fontWeight: '800', fontSize: FontSizes.sm },
  heroTrust: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', gap: Spacing.md, marginTop: Spacing.lg },
  heroTrustItem: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  heroTrustText: { color: 'rgba(255,255,255,0.9)', fontSize: FontSizes.xs, fontWeight: '600' },

  centerWrap: { alignItems: 'center', paddingHorizontal: Spacing.lg },
  content: { width: '100%', maxWidth: MaxContentWidth, paddingVertical: Spacing.xl },
  sectionEyebrow: { fontSize: FontSizes.xs, fontWeight: '800', color: Colors.slate, textTransform: 'uppercase', letterSpacing: 0.6 },
  sectionTitle: { fontSize: FontSizes.lg, fontWeight: '800', color: Colors.ink, marginTop: 4, marginBottom: Spacing.md },
  about: { fontSize: FontSizes.sm, color: Colors.ink, lineHeight: 21 },

  serviceList: { gap: Spacing.md },
  serviceCard: { backgroundColor: Colors.white, borderRadius: Radius.lg, padding: Spacing.lg, borderWidth: 1, borderColor: Colors.line },
  serviceIcon: { width: 44, height: 44, borderRadius: Radius.md, alignItems: 'center', justifyContent: 'center', marginBottom: Spacing.sm },
  serviceTitle: { fontSize: FontSizes.base, fontWeight: '800', color: Colors.ink, marginBottom: 4 },
  serviceBlurb: { fontSize: FontSizes.xs, color: Colors.slate, marginBottom: Spacing.sm },
  serviceItemRow: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 4 },
  serviceItemText: { fontSize: FontSizes.xs, color: Colors.ink },

  hoursList: { backgroundColor: Colors.white, borderRadius: Radius.lg, padding: Spacing.md, borderWidth: 1, borderColor: Colors.line },
  hoursListRow: { flexDirection: 'row', justifyContent: 'space-between', paddingVertical: 6 },
  hoursListDay: { fontSize: FontSizes.sm, color: Colors.slate },
  hoursListVal: { fontSize: FontSizes.sm, color: Colors.slate },

  whyGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.md },
  whyItem: { width: '47%', backgroundColor: Colors.white, borderRadius: Radius.lg, padding: Spacing.md, borderWidth: 1, borderColor: Colors.line },
  whyIcon: { width: 34, height: 34, borderRadius: Radius.md, alignItems: 'center', justifyContent: 'center', marginBottom: Spacing.sm },
  whyTitle: { fontSize: FontSizes.sm, fontWeight: '800', color: Colors.ink, marginBottom: 2 },
  whyBody: { fontSize: FontSizes.xs, color: Colors.slate, lineHeight: 16 },

  reviewList: { gap: Spacing.md },
  reviewCard: { backgroundColor: Colors.white, borderRadius: Radius.lg, padding: Spacing.lg, borderWidth: 1, borderColor: Colors.line },
  reviewStars: { flexDirection: 'row', gap: 2, marginBottom: Spacing.xs },
  reviewText: { fontSize: FontSizes.sm, color: Colors.ink, lineHeight: 20, fontStyle: 'italic' },
  reviewAuthor: { fontSize: FontSizes.xs, color: Colors.slate, fontWeight: '700', marginTop: Spacing.sm },

  financingStrip: { flexDirection: 'row', alignItems: 'center', gap: Spacing.sm, marginTop: Spacing.xl, padding: Spacing.md, borderRadius: Radius.lg, borderWidth: 1, backgroundColor: Colors.white },
  financingText: { flex: 1, fontSize: FontSizes.sm, fontWeight: '700' },

  areaRow: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: Spacing.xl },
  areaText: { fontSize: FontSizes.sm, color: Colors.slate },
  divider: { height: 1, backgroundColor: Colors.line, marginVertical: Spacing.xl },

  successWrap: { alignItems: 'center', paddingVertical: Spacing.xl, gap: Spacing.sm },
  successTitle: { fontSize: FontSizes.lg, fontWeight: '800', color: Colors.ink },
  successBody: { fontSize: FontSizes.sm, color: Colors.slate, textAlign: 'center' },

  formTitle: { fontSize: FontSizes.xl, fontWeight: '900', color: Colors.ink, marginTop: 4 },
  formSubtitle: { fontSize: FontSizes.sm, color: Colors.slate, marginBottom: Spacing.lg },
  fieldLabel: { fontSize: FontSizes.xs, fontWeight: '700', color: Colors.slate, marginTop: Spacing.md, marginBottom: Spacing.xs },
  input: { borderWidth: 1, borderColor: Colors.line, borderRadius: Radius.md, paddingHorizontal: Spacing.md, paddingVertical: 10, fontSize: FontSizes.base, color: Colors.ink, backgroundColor: Colors.white },
  inputError: { borderColor: Colors.danger },
  multilineInput: { minHeight: 80, textAlignVertical: 'top' },
  errorText: { color: Colors.danger, fontSize: FontSizes.xs, marginTop: 4 },
  chipRow: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.xs },
  tradeChip: { paddingHorizontal: Spacing.md, paddingVertical: 8, borderRadius: Radius.pill, borderWidth: 1, borderColor: Colors.line, backgroundColor: Colors.white },
  tradeChipText: { fontSize: FontSizes.xs, fontWeight: '700', color: Colors.slate },
  tradeChipTextSelected: { color: Colors.white },
  submitBtn: { marginTop: Spacing.lg, borderRadius: Radius.md, paddingVertical: Spacing.md, alignItems: 'center' },
  submitBtnText: { color: Colors.white, fontWeight: '800', fontSize: FontSizes.base },

  footer: { alignItems: 'center', marginTop: Spacing.xxl, gap: Spacing.sm },
  socialRow: { flexDirection: 'row', gap: Spacing.md },
  socialBtn: { width: 36, height: 36, borderRadius: Radius.pill, backgroundColor: Colors.white, borderWidth: 1, borderColor: Colors.line, alignItems: 'center', justifyContent: 'center' },
  footerContact: { fontSize: FontSizes.xs, color: Colors.slate },
  footerLicense: { fontSize: FontSizes.xs, color: Colors.gray, marginTop: 2 },
  poweredBy: { fontSize: FontSizes.xs, color: Colors.gray },
});

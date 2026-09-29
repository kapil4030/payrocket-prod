/**
 * The owner's public website editor -- ported from the prototype's
 * website.tsx (docs/15 backlog, P2) onto the real backend, live request
 * 2026-09-22: "every tenant should be able to build their website." Reads
 * tenant + business_settings straight through PostgREST (RLS-scoped to this
 * tenant, same as every other screen); every edit goes through the real
 * site.update command, which is what the public /site/[slug] screen (via the
 * site-public Edge Function) actually renders. No draft/save step -- changes
 * land as the owner makes them, same convention as More's crew rules.
 */
import Ionicons from '@expo/vector-icons/Ionicons';
import { useRouter } from 'expo-router';
import React, { useEffect, useState } from 'react';
import { Linking, Platform, Pressable, ScrollView, StyleSheet, Switch, Text, TextInput, View } from 'react-native';

import { useCommand, useSelect } from '@/lib/data';
import { notify } from '@/lib/notice';
import { useSession } from '@/lib/session-context';
import { Colors, FontSizes, Radius, Spacing } from '@/lib/theme';
import { Button, Card, ErrorNote, Loading, SectionLabel } from '@/lib/ui';
import type { BusinessHours, SiteReview, SocialLink } from './site/[slug]';

interface TenantRow { id: string; name: string; slug: string; trades: string[] }
interface SettingsSiteRow {
  site_published: boolean; site_tagline: string; site_about: string; site_phone: string;
  site_service_area: string; site_logo: string; site_brand_color: string; site_accent_color: string;
  site_hours: BusinessHours; site_social_links: SocialLink[];
  /** O23 (0030). */
  site_reviews: SiteReview[]; site_license: string; site_financing_enabled: boolean;
}

const TRADES = ['HVAC', 'Plumbing', 'Electrical', 'General'];
const BRAND_SWATCHES = ['#16213A', '#0F4C5C', '#1F5A8A', '#5B2A86', '#7A1F3D', '#222222'];
const ACCENT_SWATCHES = ['#D9631E', '#E0A500', '#1A7A3E', '#B3261E', '#1F5A8A', '#C2410C'];
const LOGO_OPTIONS = ['🔧', '🛠️', '❄️', '💧', '🔥', '⚡', '🏠', 'BH'];
const PLATFORMS = ['Instagram', 'Facebook', 'X', 'Google', 'Yelp'];
const PLATFORM_ICON: Record<string, keyof typeof Ionicons.glyphMap> = {
  Instagram: 'logo-instagram', Facebook: 'logo-facebook', X: 'logo-twitter', Google: 'logo-google', Yelp: 'star',
};
const HEX_RE = /^#[0-9a-fA-F]{6}$/;
const DAY_ORDER = [1, 2, 3, 4, 5, 6, 0];
const DAY_NAMES: Record<number, string> = { 0: 'Sunday', 1: 'Monday', 2: 'Tuesday', 3: 'Wednesday', 4: 'Thursday', 5: 'Friday', 6: 'Saturday' };
const DEFAULT_HOURS: BusinessHours = {
  '0': { open: '9:00 AM', close: '5:00 PM', closed: true },
  '1': { open: '8:00 AM', close: '5:00 PM' }, '2': { open: '8:00 AM', close: '5:00 PM' },
  '3': { open: '8:00 AM', close: '5:00 PM' }, '4': { open: '8:00 AM', close: '5:00 PM' },
  '5': { open: '8:00 AM', close: '5:00 PM' }, '6': { open: '9:00 AM', close: '1:00 PM', closed: true },
};

function publicSiteUrl(slug: string): string {
  if (Platform.OS === 'web' && typeof window !== 'undefined') return `${window.location.origin}/site/${slug}`;
  return `https://app.payrocket.ai/site/${slug}`;
}

export default function WebsiteScreen() {
  const session = useSession();
  const router = useRouter();
  const cmd = useCommand();
  const tenant = useSelect<TenantRow>('tenant');
  const settings = useSelect<SettingsSiteRow>('business_settings');
  const t = tenant.rows[0];
  const s = settings.rows[0];

  const [name, setName] = useState('');
  const [tagline, setTagline] = useState('');
  const [about, setAbout] = useState('');
  const [phone, setPhone] = useState('');
  const [serviceArea, setServiceArea] = useState('');
  const [brandHex, setBrandHex] = useState('#16213A');
  const [accentHex, setAccentHex] = useState('#D9631E');
  const [hours, setHours] = useState<BusinessHours>(DEFAULT_HOURS);
  const [reviews, setReviews] = useState<SiteReview[]>([]);
  const [license, setLicense] = useState('');
  const [hydrated, setHydrated] = useState(false);

  // Local editable copies hydrate once from the server rows, then edit
  // freely; server rows are still the source of truth for chips/toggles/
  // publish (those commit immediately, no local mirror needed).
  useEffect(() => {
    if (hydrated || !t) return;
    setName(t.name);
    setTagline(s?.site_tagline ?? '');
    setAbout(s?.site_about ?? '');
    setPhone(s?.site_phone ?? '');
    setServiceArea(s?.site_service_area ?? '');
    setBrandHex(s?.site_brand_color ?? '#16213A');
    setAccentHex(s?.site_accent_color ?? '#D9631E');
    setHours(s && Object.keys(s.site_hours ?? {}).length > 0 ? s.site_hours : DEFAULT_HOURS);
    setReviews(s?.site_reviews ?? []);
    setLicense(s?.site_license ?? '');
    setHydrated(true);
  }, [t, s, hydrated]);

  if (session.actor?.role !== 'owner') {
    return (
      <View style={styles.screen}>
        <Text style={styles.metaCenter}>Only the owner can edit the website.</Text>
      </View>
    );
  }
  if ((tenant.loading || settings.loading) && !hydrated) return <Loading label="Loading your website…" />;
  if (tenant.error) return <ErrorNote message={tenant.error} onRetry={tenant.refresh} />;
  if (!t) return <ErrorNote message="Could not load your business." onRetry={tenant.refresh} />;

  const services = t.trades ?? [];
  const socialLinks = s?.site_social_links ?? [];
  const published = s?.site_published ?? false;
  const logo = s?.site_logo ?? '';
  const financingEnabled = s?.site_financing_enabled ?? false;

  function commitReviews(next: SiteReview[]) {
    // Drop drafts the owner hasn't finished (name/text still blank) rather than
    // erroring on every blur while they're mid-edit; a finished row is what
    // customers see. site.update replaces the whole list, same as socialLinks.
    void cmd.run('site.update', { reviews: next.filter((r) => r.name.trim() && r.text.trim()) });
  }
  function updateReview(i: number, patch: Partial<SiteReview>): SiteReview[] {
    const next = reviews.map((r, idx) => (idx === i ? { ...r, ...patch } : r));
    setReviews(next);
    return next;
  }
  function addReview() {
    if (reviews.length >= 10) return;
    setReviews([...reviews, { name: '', stars: 5, text: '', city: '' }]);
  }
  function removeReview(i: number) {
    const next = reviews.filter((_, idx) => idx !== i);
    setReviews(next);
    commitReviews(next);
  }
  function setStars(i: number, stars: number) {
    commitReviews(updateReview(i, { stars }));
  }
  function toggleFinancing() {
    void cmd.run('site.update', { financingEnabled: !financingEnabled });
  }

  function toggleTrade(trade: string) {
    const next = services.includes(trade) ? services.filter((x) => x !== trade) : [...services, trade];
    void cmd.run('site.update', { services: next });
  }
  function commitBrandHex() {
    if (HEX_RE.test(brandHex.trim())) void cmd.run('site.update', { brandColor: brandHex.trim() });
    else setBrandHex(s?.site_brand_color ?? '#16213A');
  }
  function commitAccentHex() {
    if (HEX_RE.test(accentHex.trim())) void cmd.run('site.update', { accentColor: accentHex.trim() });
    else setAccentHex(s?.site_accent_color ?? '#D9631E');
  }
  function updateSocial(index: number, patch: Partial<SocialLink>) {
    const next = socialLinks.map((l, i) => (i === index ? { ...l, ...patch } : l));
    void cmd.run('site.update', { socialLinks: next });
  }
  function addSocial() {
    const used = new Set(socialLinks.map((l) => l.platform));
    const platform = PLATFORMS.find((p) => !used.has(p)) ?? 'Instagram';
    void cmd.run('site.update', { socialLinks: [...socialLinks, { platform, url: '' }] });
  }
  function removeSocial(index: number) {
    void cmd.run('site.update', { socialLinks: socialLinks.filter((_, i) => i !== index) });
  }
  function setDayHours(day: number, patch: Partial<BusinessHours[string]>) {
    const next = { ...hours, [day]: { ...(hours[day] ?? { open: '9:00 AM', close: '5:00 PM' }), ...patch } };
    setHours(next);
  }
  async function togglePublish(next: boolean) {
    const r = await cmd.run('site.update', { published: next });
    if (r) notify(next ? 'Your site is live.' : 'Your site is hidden from customers.');
  }

  const url = publicSiteUrl(t.slug);

  return (
    <ScrollView style={styles.screen} contentContainerStyle={styles.content}>
      {cmd.error ? <ErrorNote message={cmd.error} onRetry={cmd.clearError} /> : null}

      <Pressable
        style={[styles.previewCta, { backgroundColor: brandHex }]}
        onPress={() => router.push(`/site/${t.slug}` as never)}
        accessibilityRole="button"
        accessibilityLabel="Preview your public website"
      >
        <Ionicons name="globe-outline" size={18} color={Colors.white} />
        <View style={{ flex: 1, marginLeft: Spacing.sm }}>
          <Text style={styles.previewTitle}>Preview your public site</Text>
          <Text style={styles.previewSub} numberOfLines={1}>{url}</Text>
        </View>
        <Ionicons name="arrow-forward" size={18} color={Colors.white} />
      </Pressable>
      <Pressable onPress={() => Linking.openURL(url)} accessibilityRole="button">
        <Text style={styles.copyLink}>Open the live link ↗</Text>
      </Pressable>
      {!published ? (
        // Unpublished is the default after signup; say so up top, not only in the last card.
        <Card style={{ backgroundColor: Colors.warningBg }}>
          <Text style={{ color: Colors.ink, fontWeight: '700' }}>Your site is hidden — visitors see "This page isn't available".</Text>
          <Button label={cmd.busy ? 'Publishing…' : 'Publish my site'} onPress={() => void togglePublish(true)} disabled={cmd.busy} />
        </Card>
      ) : null}

      <SectionLabel>Business details</SectionLabel>
      <Card>
        <Field label="Business name">
          <TextInput
            style={styles.input} value={name} onChangeText={setName}
            onBlur={() => name.trim() && name.trim() !== t.name && void cmd.run('site.update', { businessName: name.trim() })}
            placeholder="Your business name" placeholderTextColor={Colors.gray}
          />
        </Field>
        <Field label="Tagline">
          <TextInput
            style={styles.input} value={tagline} onChangeText={setTagline}
            onBlur={() => void cmd.run('site.update', { tagline })}
            placeholder="A short line that sums up what you do" placeholderTextColor={Colors.gray}
          />
        </Field>
        <Field label="About">
          <TextInput
            style={[styles.input, styles.multiline]} value={about} onChangeText={setAbout}
            onBlur={() => void cmd.run('site.update', { about })}
            placeholder="Tell customers about your business" placeholderTextColor={Colors.gray}
            multiline numberOfLines={4} textAlignVertical="top"
          />
        </Field>
        <Field label="Phone">
          <TextInput
            style={styles.input} value={phone} onChangeText={setPhone}
            onBlur={() => void cmd.run('site.update', { phone })}
            placeholder="(555) 555-5555" placeholderTextColor={Colors.gray} keyboardType="phone-pad"
          />
        </Field>
        <Field label="Service area">
          <TextInput
            style={styles.input} value={serviceArea} onChangeText={setServiceArea}
            onBlur={() => void cmd.run('site.update', { serviceArea })}
            placeholder="e.g. Austin, TX and surrounding areas" placeholderTextColor={Colors.gray}
          />
        </Field>
        <Field label="Services offered" last>
          <View style={styles.chipRow}>
            {TRADES.map((tr) => {
              const on = services.includes(tr);
              return (
                <Pressable key={tr} onPress={() => toggleTrade(tr)} style={[styles.chip, on && styles.chipSelected]}>
                  <Text style={[styles.chipText, on && styles.chipTextSelected]}>{tr}</Text>
                </Pressable>
              );
            })}
          </View>
        </Field>
      </Card>

      <SectionLabel>Business hours</SectionLabel>
      <Card>
        {DAY_ORDER.map((day, idx) => {
          const h = hours[day] ?? { open: '9:00 AM', close: '5:00 PM' };
          const isLast = idx === DAY_ORDER.length - 1;
          return (
            <View key={day} style={[styles.hoursRow, !isLast && styles.hoursRowBorder]}>
              <Switch
                value={!h.closed}
                onValueChange={(open) => { setDayHours(day, { closed: !open }); void cmd.run('site.update', { businessHours: { ...hours, [day]: { ...h, closed: !open } } }); }}
                trackColor={{ true: Colors.accent, false: Colors.line }}
                accessibilityLabel={`Open on ${DAY_NAMES[day]}`}
              />
              <Text style={styles.hoursDay}>{DAY_NAMES[day]}</Text>
              {h.closed ? (
                <Text style={styles.hoursClosed}>Closed</Text>
              ) : (
                <View style={styles.hoursTimes}>
                  <TextInput
                    style={styles.hoursInput} value={h.open}
                    onChangeText={(v) => setDayHours(day, { open: v })}
                    accessibilityLabel={`${DAY_NAMES[day]} opening time`}
                    onBlur={() => void cmd.run('site.update', { businessHours: hours })}
                    placeholderTextColor={Colors.gray}
                  />
                  <Text style={styles.hoursDash}>–</Text>
                  <TextInput
                    style={styles.hoursInput} value={h.close}
                    onChangeText={(v) => setDayHours(day, { close: v })}
                    accessibilityLabel={`${DAY_NAMES[day]} closing time`}
                    onBlur={() => void cmd.run('site.update', { businessHours: hours })}
                    placeholderTextColor={Colors.gray}
                  />
                </View>
              )}
            </View>
          );
        })}
      </Card>

      <SectionLabel>Branding</SectionLabel>
      <Card>
        <Field label="Logo">
          <View style={styles.logoRow}>
            <View style={styles.logoPreview}>
              {logo ? <Text style={styles.logoPreviewText}>{logo}</Text> : <Ionicons name="image-outline" size={22} color={Colors.gray} />}
            </View>
            <View style={styles.chipRow}>
              {LOGO_OPTIONS.map((opt) => (
                <Pressable key={opt} onPress={() => void cmd.run('site.update', { logo: opt })} style={[styles.logoChip, logo === opt && styles.logoChipSelected]}>
                  <Text style={styles.logoChipText}>{opt}</Text>
                </Pressable>
              ))}
            </View>
          </View>
        </Field>
        <Field label="Brand color">
          <SwatchRow value={s?.site_brand_color ?? '#16213A'} options={BRAND_SWATCHES} onPick={(c) => { setBrandHex(c); void cmd.run('site.update', { brandColor: c }); }} />
          <View style={styles.hexRow}>
            <View style={[styles.hexPreview, { backgroundColor: HEX_RE.test(brandHex) ? brandHex : Colors.line }]} />
            <TextInput style={styles.hexInput} value={brandHex} onChangeText={setBrandHex} onBlur={commitBrandHex} placeholder="#16213A" placeholderTextColor={Colors.gray} autoCapitalize="characters" autoCorrect={false} />
          </View>
        </Field>
        <Field label="Accent color" last>
          <SwatchRow value={s?.site_accent_color ?? '#D9631E'} options={ACCENT_SWATCHES} onPick={(c) => { setAccentHex(c); void cmd.run('site.update', { accentColor: c }); }} />
          <View style={styles.hexRow}>
            <View style={[styles.hexPreview, { backgroundColor: HEX_RE.test(accentHex) ? accentHex : Colors.line }]} />
            <TextInput style={styles.hexInput} value={accentHex} onChangeText={setAccentHex} onBlur={commitAccentHex} placeholder="#D9631E" placeholderTextColor={Colors.gray} autoCapitalize="characters" autoCorrect={false} />
          </View>
        </Field>
      </Card>

      <SectionLabel>Social links</SectionLabel>
      <Card>
        {socialLinks.length === 0 && <Text style={styles.emptyText}>No social links yet. Add one below.</Text>}
        {socialLinks.map((link, i) => (
          <View key={i} style={[styles.socialRow, i < socialLinks.length - 1 && styles.socialRowBorder]}>
            <View style={styles.socialTop}>
              <View style={styles.platformChips}>
                {PLATFORMS.map((p) => {
                  const on = link.platform === p;
                  return (
                    <Pressable key={p} onPress={() => updateSocial(i, { platform: p })} style={[styles.platformChip, on && styles.platformChipSelected]}>
                      <Ionicons name={PLATFORM_ICON[p]} size={13} color={on ? Colors.white : Colors.slate} />
                      <Text style={[styles.platformChipText, on && styles.chipTextSelected]}>{p}</Text>
                    </Pressable>
                  );
                })}
              </View>
              <Pressable onPress={() => removeSocial(i)} hitSlop={8} accessibilityRole="button" accessibilityLabel="Remove social link">
                <Ionicons name="trash-outline" size={16} color={Colors.danger} />
              </Pressable>
            </View>
            <TextInput
              style={[styles.input, { marginTop: Spacing.sm }]} value={link.url}
              onChangeText={(v) => { const next = socialLinks.map((l, idx) => (idx === i ? { ...l, url: v } : l)); void cmd.run('site.update', { socialLinks: next }); }}
              placeholder={`https://…/${link.platform.toLowerCase()}`} placeholderTextColor={Colors.gray}
              autoCapitalize="none" autoCorrect={false} keyboardType="url"
            />
          </View>
        ))}
        <View style={{ marginTop: socialLinks.length ? Spacing.md : 0 }}>
          <Button label="Add social link" variant="secondary" onPress={addSocial} />
        </View>
      </Card>

      <SectionLabel>Reviews &amp; trust</SectionLabel>
      <Card>
        <Field label="Contractor license">
          <TextInput
            style={styles.input} value={license} onChangeText={setLicense}
            onBlur={() => void cmd.run('site.update', { license })}
            placeholder="e.g. WA Lic. SUMMIHA812KQ (leave blank to hide)" placeholderTextColor={Colors.gray}
          />
        </Field>
        <View style={styles.publishRow}>
          <View style={{ flex: 1, paddingRight: Spacing.md }}>
            <Text style={styles.publishTitle}>Financing strip</Text>
            <Text style={styles.publishDesc}>Shows an "ask us about monthly payments" line on your public site.</Text>
          </View>
          <Switch value={financingEnabled} onValueChange={toggleFinancing} trackColor={{ false: Colors.line, true: Colors.navy }} thumbColor={Colors.white} accessibilityLabel="Financing strip" disabled={cmd.busy} />
        </View>

        <Text style={[styles.fieldLabel, { marginTop: Spacing.lg }]}>Reviews</Text>
        <Text style={[styles.publishDesc, { marginBottom: Spacing.sm }]}>Up to 10 testimonials. Only finished reviews (name + words) show on your site.</Text>
        {reviews.length === 0 ? <Text style={styles.emptyText}>No reviews yet. Add one below.</Text> : null}
        {reviews.map((r, i) => (
          <View key={i} style={[styles.socialRow, styles.socialRowBorder]}>
            <View style={styles.socialTop}>
              <View style={styles.starRow}>
                {[1, 2, 3, 4, 5].map((n) => (
                  <Pressable key={n} onPress={() => setStars(i, n)} hitSlop={4} accessibilityRole="button" accessibilityLabel={`${n} star${n > 1 ? 's' : ''}`}>
                    <Ionicons name={n <= r.stars ? 'star' : 'star-outline'} size={18} color={Colors.accent} />
                  </Pressable>
                ))}
              </View>
              <Pressable onPress={() => removeReview(i)} hitSlop={8} accessibilityRole="button" accessibilityLabel="Remove review">
                <Ionicons name="trash-outline" size={16} color={Colors.danger} />
              </Pressable>
            </View>
            <TextInput
              style={[styles.input, { marginTop: Spacing.sm }]} value={r.name}
              onChangeText={(v) => updateReview(i, { name: v })} onBlur={() => commitReviews(reviews)}
              placeholder="Customer name" placeholderTextColor={Colors.gray}
            />
            <TextInput
              style={[styles.input, { marginTop: Spacing.sm }]} value={r.city ?? ''}
              onChangeText={(v) => updateReview(i, { city: v })} onBlur={() => commitReviews(reviews)}
              placeholder="City (optional)" placeholderTextColor={Colors.gray}
            />
            <TextInput
              style={[styles.input, styles.multiline, { marginTop: Spacing.sm }]} value={r.text}
              onChangeText={(v) => updateReview(i, { text: v })} onBlur={() => commitReviews(reviews)}
              placeholder="What did they say?" placeholderTextColor={Colors.gray} multiline numberOfLines={3} textAlignVertical="top" maxLength={400}
            />
          </View>
        ))}
        {reviews.length < 10 ? (
          <View style={{ marginTop: reviews.length ? Spacing.md : 0 }}>
            <Button label="Add review" variant="secondary" onPress={addReview} />
          </View>
        ) : null}
      </Card>

      <SectionLabel>Publishing</SectionLabel>
      <Card>
        <View style={styles.publishRow}>
          <View style={{ flex: 1, paddingRight: Spacing.md }}>
            <Text style={styles.publishTitle}>Published</Text>
            <Text style={styles.publishDesc}>{published ? 'Your site is live and visible to customers.' : 'Your site is hidden from customers.'}</Text>
          </View>
          <Switch value={published} onValueChange={togglePublish} trackColor={{ false: Colors.line, true: Colors.navy }} thumbColor={Colors.white} accessibilityLabel="Published" disabled={cmd.busy} />
        </View>
      </Card>

      <View style={{ height: Spacing.xl }} />
    </ScrollView>
  );
}

function Field({ label, children, last }: { label: string; children: React.ReactNode; last?: boolean }) {
  return (
    <View style={[styles.field, !last && styles.fieldSpacing]}>
      <Text style={styles.fieldLabel}>{label}</Text>
      {children}
    </View>
  );
}

function SwatchRow({ value, options, onPick }: { value: string; options: string[]; onPick: (c: string) => void }) {
  return (
    <View style={styles.swatchRow}>
      {options.map((c) => {
        const on = value.toLowerCase() === c.toLowerCase();
        return (
          <Pressable key={c} onPress={() => onPick(c)} style={[styles.swatch, { backgroundColor: c }, on && styles.swatchSelected]} accessibilityRole="button" accessibilityLabel={`Select color ${c}`} accessibilityState={{ selected: on }}>
            {on ? <Ionicons name="checkmark" size={16} color={Colors.white} /> : null}
          </Pressable>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: Colors.paper },
  content: { padding: Spacing.lg, paddingBottom: Spacing.xxxl },
  metaCenter: { flex: 1, textAlign: 'center', marginTop: Spacing.xxl, color: Colors.slate, fontSize: FontSizes.sm },

  previewCta: { flexDirection: 'row', alignItems: 'center', borderRadius: Radius.lg, padding: Spacing.md, marginBottom: Spacing.xs },
  previewTitle: { color: Colors.white, fontWeight: '800', fontSize: FontSizes.sm },
  previewSub: { color: 'rgba(255,255,255,0.85)', fontSize: FontSizes.xs, marginTop: 2 },
  copyLink: { color: Colors.info, fontSize: FontSizes.xs, fontWeight: '700', marginBottom: Spacing.md, textAlign: 'right' },

  field: { },
  fieldSpacing: { marginBottom: Spacing.md },
  fieldLabel: { fontSize: FontSizes.xs, fontWeight: '700', color: Colors.slate, marginBottom: Spacing.xs },
  input: { borderWidth: 1, borderColor: Colors.line, borderRadius: Radius.md, paddingHorizontal: Spacing.md, paddingVertical: 10, fontSize: FontSizes.base, color: Colors.ink, backgroundColor: Colors.paper },
  multiline: { minHeight: 90 },

  chipRow: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.xs },
  chip: { paddingHorizontal: Spacing.md, paddingVertical: 8, borderRadius: Radius.pill, borderWidth: 1, borderColor: Colors.line, backgroundColor: Colors.white },
  chipSelected: { backgroundColor: Colors.navy, borderColor: Colors.navy },
  chipText: { fontSize: FontSizes.xs, fontWeight: '700', color: Colors.slate },
  chipTextSelected: { color: Colors.white },

  hoursRow: { flexDirection: 'row', alignItems: 'center', paddingVertical: Spacing.sm, gap: Spacing.sm },
  hoursRowBorder: { borderBottomWidth: 1, borderBottomColor: Colors.line },
  hoursDay: { flex: 1, fontSize: FontSizes.sm, color: Colors.ink, fontWeight: '600' },
  hoursClosed: { fontSize: FontSizes.xs, color: Colors.gray, fontWeight: '700' },
  hoursTimes: { flexDirection: 'row', alignItems: 'center', gap: Spacing.xs },
  hoursInput: { borderWidth: 1, borderColor: Colors.line, borderRadius: Radius.sm, paddingHorizontal: Spacing.sm, paddingVertical: 6, fontSize: FontSizes.xs, color: Colors.ink, width: 84, backgroundColor: Colors.paper },
  hoursDash: { color: Colors.gray },

  logoRow: { flexDirection: 'row', alignItems: 'center', gap: Spacing.md, marginBottom: Spacing.sm },
  logoPreview: { width: 48, height: 48, borderRadius: Radius.md, backgroundColor: Colors.paper, borderWidth: 1, borderColor: Colors.line, alignItems: 'center', justifyContent: 'center' },
  logoPreviewText: { fontSize: 22 },
  logoChip: { width: 36, height: 36, borderRadius: Radius.sm, borderWidth: 1, borderColor: Colors.line, alignItems: 'center', justifyContent: 'center', backgroundColor: Colors.white },
  logoChipSelected: { borderColor: Colors.accent, borderWidth: 2 },
  logoChipText: { fontSize: 16 },

  swatchRow: { flexDirection: 'row', gap: Spacing.sm, marginBottom: Spacing.sm },
  swatch: { width: 30, height: 30, borderRadius: Radius.pill, alignItems: 'center', justifyContent: 'center' },
  swatchSelected: { borderWidth: 2, borderColor: Colors.ink },
  hexRow: { flexDirection: 'row', alignItems: 'center', gap: Spacing.sm },
  hexPreview: { width: 24, height: 24, borderRadius: Radius.sm, borderWidth: 1, borderColor: Colors.line },
  hexInput: { flex: 1, borderWidth: 1, borderColor: Colors.line, borderRadius: Radius.md, paddingHorizontal: Spacing.md, paddingVertical: 8, fontSize: FontSizes.sm, color: Colors.ink, backgroundColor: Colors.paper },

  emptyText: { fontSize: FontSizes.sm, color: Colors.gray, marginBottom: Spacing.sm },
  socialRow: { paddingVertical: Spacing.sm },
  socialRowBorder: { borderBottomWidth: 1, borderBottomColor: Colors.line, marginBottom: Spacing.sm },
  socialTop: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  platformChips: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, flex: 1 },
  platformChip: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: Spacing.sm, paddingVertical: 6, borderRadius: Radius.pill, borderWidth: 1, borderColor: Colors.line, backgroundColor: Colors.white },
  platformChipSelected: { backgroundColor: Colors.navy, borderColor: Colors.navy },
  platformChipText: { fontSize: 11, fontWeight: '700', color: Colors.slate },
  starRow: { flexDirection: 'row', gap: 2, alignItems: 'center' },

  publishRow: { flexDirection: 'row', alignItems: 'center' },
  publishTitle: { fontSize: FontSizes.sm, fontWeight: '800', color: Colors.ink },
  publishDesc: { fontSize: FontSizes.xs, color: Colors.slate, marginTop: 2 },
});

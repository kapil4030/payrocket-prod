/**
 * The owner's public website editor (live request 2026-09-22: "every tenant should be able to build their
 * website"). Reads tenant + business_settings through PostgREST (RLS-scoped); every edit lands through the real
 * site.update command, which is what /site/[slug] renders.
 *
 * Oct 1 rework (Kapil: "as I make changes, they are very slow on screen — brand color, financing strip … a lot of
 * delay"; "give customers the ability to leverage AI"; "there is no logo"; "the created site is very bland"):
 *   - ONE local draft is the screen's truth. A tap or keystroke changes the draft instantly; saving happens behind
 *     it — toggles/swatches flush right away, typing is debounced — and never triggers a refresh of every list in
 *     the app (the old path waited for site.update AND refreshAll before a swatch even moved).
 *   - A live preview renders the draft with the same component customers get (components/BusinessSite.tsx):
 *     side by side on a wide screen, an Edit / Preview switch on a phone.
 *   - "Write it for me" drafts the headline and about from the business's own facts (site.aiDraft); it's an
 *     editable draft with undo, labelled honestly when it's the no-AI starter.
 *   - Upload a real logo (PNG/JPEG/WebP, downscaled on web, ≤200 KB) — the emoji marks stay as a quick option.
 */
import Ionicons from '@expo/vector-icons/Ionicons';
import * as ImagePicker from 'expo-image-picker';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Linking, Platform, Pressable, ScrollView, StyleSheet, Switch, Text, TextInput, useWindowDimensions, View } from 'react-native';

import type { CommandInput } from '@field-os/client';
import { BusinessSite, SiteLogo, type BusinessHours, type SiteData, type SiteReview, type SocialLink } from '@/components/BusinessSite';
import { useSelect } from '@/lib/data';
import { notify } from '@/lib/notice';
import { refreshAll } from '@/lib/refresh-bus';
import { useSession, useSessionStore } from '@/lib/session-context';
import { Colors, FontSizes, Radius, Spacing } from '@/lib/theme';
import { Button, Card, ErrorNote, Loading, SectionLabel } from '@/lib/ui';

interface TenantRow { id: string; name: string; slug: string; trades: string[] }
interface SettingsSiteRow {
  site_published: boolean; site_tagline: string; site_about: string; site_phone: string;
  site_service_area: string; site_logo: string; site_brand_color: string; site_accent_color: string;
  site_hours: BusinessHours; site_social_links: SocialLink[];
  site_reviews: SiteReview[]; site_license: string; site_financing_enabled: boolean;
  /** 0032 */
  site_logo_image?: string;
}
type SiteInput = CommandInput<'site.update'>;
interface Draft extends SiteData { published: boolean }

const TRADES = ['HVAC', 'Plumbing', 'Electrical', 'General'];
const BRAND_SWATCHES = ['#16213A', '#0F4C5C', '#1F5A8A', '#5B2A86', '#7A1F3D', '#222222'];
const ACCENT_SWATCHES = ['#D9631E', '#E0A500', '#1A7A3E', '#B3261E', '#1F5A8A', '#C2410C'];
const LOGO_OPTIONS = ['🔧', '🛠️', '❄️', '💧', '🔥', '⚡', '🏠'];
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
/** Same ceiling the server enforces (site.ts MAX_LOGO_DATA_URL); checked here so the owner hears it before upload. */
const MAX_LOGO_DATA_URL = 280_000;
const TYPE_DEBOUNCE_MS = 700;
/** Editor and preview side by side from this content width up. */
const SPLIT_AT = 1100;

function publicSiteUrl(slug: string): string {
  if (Platform.OS === 'web' && typeof window !== 'undefined') return `${window.location.origin}/site/${slug}`;
  return `https://app.payrocket.ai/site/${slug}`;
}

function fromRows(t: TenantRow, s: SettingsSiteRow | undefined): Draft {
  return {
    slug: t.slug,
    businessName: t.name,
    services: t.trades ?? [],
    tagline: s?.site_tagline ?? '',
    about: s?.site_about ?? '',
    phone: s?.site_phone ?? '',
    serviceArea: s?.site_service_area ?? '',
    logo: s?.site_logo ?? '',
    logoImage: s?.site_logo_image ?? '',
    brandColor: s?.site_brand_color || '#16213A',
    accentColor: s?.site_accent_color || '#D9631E',
    businessHours: s && Object.keys(s.site_hours ?? {}).length > 0 ? s.site_hours : DEFAULT_HOURS,
    socialLinks: s?.site_social_links ?? [],
    reviews: s?.site_reviews ?? [],
    license: s?.site_license ?? '',
    financingEnabled: s?.site_financing_enabled ?? false,
    published: s?.site_published ?? false,
  };
}

/** Web: downscale to ≤320px on a canvas so a phone photo or big PNG fits the 200 KB cap. */
async function shrinkOnWeb(dataUrl: string): Promise<string> {
  if (Platform.OS !== 'web' || typeof document === 'undefined') return dataUrl;
  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const i = new (globalThis as unknown as { Image: { new (): HTMLImageElement } }).Image();
    i.onload = () => resolve(i);
    i.onerror = () => reject(new Error('unreadable image'));
    i.src = dataUrl;
  });
  const scale = Math.min(1, 320 / Math.max(img.width, img.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(img.width * scale));
  canvas.height = Math.max(1, Math.round(img.height * scale));
  canvas.getContext('2d')?.drawImage(img, 0, 0, canvas.width, canvas.height);
  const png = canvas.toDataURL('image/png');
  return png.length <= MAX_LOGO_DATA_URL ? png : canvas.toDataURL('image/jpeg', 0.85);
}

type SaveState = 'idle' | 'saving' | 'saved' | 'error';

export default function WebsiteScreen() {
  const session = useSession();
  const store = useSessionStore();
  const tenant = useSelect<TenantRow>('tenant');
  const settings = useSelect<SettingsSiteRow>('business_settings');
  const t = tenant.rows[0];
  const s = settings.rows[0];
  const win = useWindowDimensions();
  const [areaW, setAreaW] = useState(win.width);

  const [draft, setDraft] = useState<Draft | null>(null);
  const [brandHex, setBrandHex] = useState('');
  const [accentHex, setAccentHex] = useState('');
  const [mode, setMode] = useState<'edit' | 'preview'>('edit');
  const [save, setSave] = useState<SaveState>('idle');
  const [saveError, setSaveError] = useState<string | null>(null);
  const [logoError, setLogoError] = useState<string | null>(null);
  const [ai, setAi] = useState<{ open: boolean; notes: string; busy: boolean; note: string | null; undo: { tagline: string; about: string } | null }>({ open: false, notes: '', busy: false, note: null, undo: null });

  const pending = useRef<SiteInput>({});
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const inflight = useRef(false);

  useEffect(() => {
    if (draft || !t || settings.loading) return;
    const d = fromRows(t, s);
    setDraft(d);
    setBrandHex(d.brandColor);
    setAccentHex(d.accentColor);
  }, [t, s, draft, settings.loading]);

  const flush = useCallback(async (): Promise<boolean> => {
    if (timer.current) { clearTimeout(timer.current); timer.current = null; }
    if (inflight.current) { timer.current = setTimeout(() => void flush(), 150); return true; }
    const input = pending.current;
    if (Object.keys(input).length === 0) return true;
    pending.current = {};
    inflight.current = true;
    setSave('saving');
    try {
      await store.client().command('site.update', input);
      setSave('saved');
      setSaveError(null);
      return true;
    } catch (e) {
      // put the unsent change back (newer edits to the same field win) so "Try again" resends it
      pending.current = { ...input, ...pending.current };
      setSave('error');
      setSaveError(e instanceof Error ? e.message : 'Could not save that change.');
      return false;
    } finally {
      inflight.current = false;
    }
  }, [store]);

  // leaving the screen never drops an edit, and the rest of the app picks up a renamed business / new trades
  useEffect(() => () => { void flush().then(() => refreshAll()); }, [flush]);

  /** Change the draft now; save behind it. `typing` debounces, everything else saves immediately. */
  const change = useCallback((local: Partial<Draft>, server: SiteInput, typing = false) => {
    setDraft((d) => (d ? { ...d, ...local } : d));
    pending.current = { ...pending.current, ...server };
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => void flush(), typing ? TYPE_DEBOUNCE_MS : 0);
  }, [flush]);

  if (session.actor?.role !== 'owner') {
    return (
      <View style={styles.screen}>
        <Text style={styles.metaCenter}>Only the owner can edit the website.</Text>
      </View>
    );
  }
  if (tenant.error) return <ErrorNote message={tenant.error} onRetry={tenant.refresh} />;
  if (!draft) {
    if (!tenant.loading && !t) return <ErrorNote message="Could not load your business." onRetry={tenant.refresh} />;
    return <Loading label="Loading your website…" />;
  }
  const d = draft;

  // ---- field helpers -------------------------------------------------------------------------------------------
  const finishedReviews = (rs: SiteReview[]) => rs.filter((r) => r.name.trim() && r.text.trim());
  const setReviews = (rs: SiteReview[], typing = false) => change({ reviews: rs }, { reviews: finishedReviews(rs) }, typing);
  const setSocial = (ls: SocialLink[], typing = false) => change({ socialLinks: ls }, { socialLinks: ls }, typing);
  const setHours = (h: BusinessHours, typing = false) => change({ businessHours: h }, { businessHours: h }, typing);
  const toggleTrade = (tr: string) => {
    const next = d.services.includes(tr) ? d.services.filter((x) => x !== tr) : [...d.services, tr];
    change({ services: next }, { services: next });
  };
  const pickBrand = (c: string) => { setBrandHex(c); change({ brandColor: c }, { brandColor: c }); };
  const pickAccent = (c: string) => { setAccentHex(c); change({ accentColor: c }, { accentColor: c }); };
  const typeHex = (v: string, which: 'brand' | 'accent') => {
    (which === 'brand' ? setBrandHex : setAccentHex)(v);
    const c = v.trim();
    if (HEX_RE.test(c)) change(which === 'brand' ? { brandColor: c } : { accentColor: c }, which === 'brand' ? { brandColor: c } : { accentColor: c }, true);
  };
  async function togglePublish(next: boolean) {
    change({ published: next }, { published: next });
    if (await flush()) notify(next ? 'Your site is live.' : 'Your site is hidden from customers.');
  }

  async function uploadLogo() {
    setLogoError(null);
    if (Platform.OS !== 'web') {
      const perm = await ImagePicker.requestMediaLibraryPermissionsAsync();
      if (!perm.granted) { setLogoError('Allow photo access to pick your logo.'); return; }
    }
    const res = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ImagePicker.MediaTypeOptions.Images, allowsEditing: Platform.OS !== 'web', aspect: [1, 1], quality: 0.6, base64: true,
    });
    if (res.canceled || !res.assets[0]) return;
    const a = res.assets[0];
    let url = a.uri.startsWith('data:') ? a.uri : '';
    if (!url && a.base64) {
      const mime = a.mimeType === 'image/png' || a.mimeType === 'image/webp' ? a.mimeType : 'image/jpeg';
      url = `data:${mime};base64,${a.base64}`;
    }
    if (!url) { setLogoError('Could not read that image — try a PNG or JPEG.'); return; }
    try { url = await shrinkOnWeb(url); } catch { setLogoError('Could not read that image — try a PNG or JPEG.'); return; }
    if (!/^data:image\/(png|jpeg|webp);base64,/.test(url)) { setLogoError('The logo must be a PNG, JPEG or WebP image.'); return; }
    if (url.length > MAX_LOGO_DATA_URL) { setLogoError('That logo is too large — pick an image under 200 KB.'); return; }
    change({ logoImage: url }, { logoImage: url });
  }

  async function writeForMe() {
    setAi((x) => ({ ...x, busy: true, note: null }));
    try {
      const out = await store.client().command('site.aiDraft', { notes: ai.notes.trim() || undefined });
      const undo = { tagline: d.tagline, about: d.about };
      change({ tagline: out.tagline, about: out.about }, { tagline: out.tagline, about: out.about });
      setAi((x) => ({
        ...x, busy: false, open: false, undo,
        note: out.source === 'ai'
          ? 'Drafted from your details — read it over and make it yours.'
          : 'A starter draft from your trades and area (AI writing isn’t switched on yet) — edit freely.',
      }));
    } catch (e) {
      setAi((x) => ({ ...x, busy: false, note: e instanceof Error ? e.message : 'Could not write a draft right now.' }));
    }
  }

  const url = publicSiteUrl(d.slug);
  const split = areaW >= SPLIT_AT;
  const previewW = split ? Math.max(380, areaW - 560) : areaW;
  const preview = (
    <BusinessSite site={d} width={previewW} form={<PreviewForm site={d} />} />
  );

  const editor = (
    <ScrollView style={styles.screen} contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
      <View style={styles.topRow}>
        <View style={{ flex: 1 }}>
          <Text style={styles.urlLabel}>Your site</Text>
          <Pressable onPress={() => void Linking.openURL(url)} accessibilityRole="link">
            <Text style={styles.url} numberOfLines={1}>{url.replace(/^https?:\/\//, '')} ↗</Text>
          </Pressable>
        </View>
        {split ? <SaveBadge state={save} /> : null}
      </View>
      {save === 'error' && saveError ? <ErrorNote message={saveError} onRetry={() => void flush()} /> : null}

      <Card style={d.published ? undefined : { backgroundColor: Colors.warningBg }}>
        <View style={styles.publishRow}>
          <View style={{ flex: 1, paddingRight: Spacing.md }}>
            <Text style={styles.publishTitle}>{d.published ? 'Published' : 'Not published yet'}</Text>
            <Text style={styles.publishDesc}>{d.published ? 'Live — customers can find it and request service.' : 'Visitors see "This page isn’t available" until you publish.'}</Text>
          </View>
          <Switch value={d.published} onValueChange={(v) => void togglePublish(v)} trackColor={{ false: Colors.line, true: Colors.navy }} thumbColor={Colors.white} accessibilityLabel="Published" />
        </View>
      </Card>

      <SectionLabel>Your story</SectionLabel>
      <Card>
        <View style={styles.aiBox}>
          <View style={styles.aiHead}>
            <Ionicons name="sparkles" size={18} color={Colors.accent} />
            <View style={{ flex: 1 }}>
              <Text style={styles.aiTitle}>Write it for me</Text>
              <Text style={styles.publishDesc}>Drafts your headline and About from your trades, area and anything you add — nothing invented.</Text>
            </View>
          </View>
          {ai.open ? (
            <>
              <TextInput
                style={[styles.input, styles.multiline, { marginTop: Spacing.sm, minHeight: 70 }]} value={ai.notes}
                onChangeText={(v) => setAi((x) => ({ ...x, notes: v }))} multiline textAlignVertical="top" maxLength={600}
                placeholder="Optional: what makes you different? e.g. family-owned, 24/7 emergency calls, free estimates"
                placeholderTextColor={Colors.gray}
              />
              <View style={styles.aiBtns}>
                <Button label={ai.busy ? 'Writing…' : 'Write my headline & About'} onPress={() => void writeForMe()} disabled={ai.busy} />
                <Pressable onPress={() => setAi((x) => ({ ...x, open: false }))} hitSlop={8}><Text style={styles.linkText}>Cancel</Text></Pressable>
              </View>
            </>
          ) : (
            <View style={styles.aiBtns}>
              <Button label={d.tagline || d.about ? 'Rewrite with AI' : 'Write it for me'} variant="secondary" onPress={() => setAi((x) => ({ ...x, open: true, note: null }))} />
            </View>
          )}
          {ai.note ? (
            <View style={styles.aiNote}>
              <Text style={[styles.publishDesc, { flex: 1 }]}>{ai.note}</Text>
              {ai.undo ? (
                <Pressable onPress={() => { const u = ai.undo!; change(u, u); setAi((x) => ({ ...x, undo: null, note: 'Restored your previous text.' })); }} hitSlop={8}>
                  <Text style={styles.linkText}>Undo</Text>
                </Pressable>
              ) : null}
            </View>
          ) : null}
        </View>

        <Field label="Headline">
          <TextInput
            style={styles.input} value={d.tagline} onChangeText={(v) => change({ tagline: v }, { tagline: v }, true)}
            placeholder="e.g. Heating & cooling you can count on in Austin" placeholderTextColor={Colors.gray} maxLength={140}
          />
        </Field>
        <Field label="About" last>
          <TextInput
            style={[styles.input, styles.multiline]} value={d.about} onChangeText={(v) => change({ about: v }, { about: v }, true)}
            placeholder="Tell customers who you are and how you work" placeholderTextColor={Colors.gray}
            multiline numberOfLines={4} textAlignVertical="top"
          />
        </Field>
      </Card>

      <SectionLabel>Business details</SectionLabel>
      <Card>
        <Field label="Business name">
          <TextInput
            style={styles.input} value={d.businessName}
            onChangeText={(v) => change({ businessName: v }, v.trim() ? { businessName: v.trim() } : {}, true)}
            placeholder="Your business name" placeholderTextColor={Colors.gray}
          />
        </Field>
        <Field label="Phone">
          <TextInput
            style={styles.input} value={d.phone} onChangeText={(v) => change({ phone: v }, { phone: v }, true)}
            placeholder="(555) 555-5555" placeholderTextColor={Colors.gray} keyboardType="phone-pad"
          />
        </Field>
        <Field label="Service area">
          <TextInput
            style={styles.input} value={d.serviceArea} onChangeText={(v) => change({ serviceArea: v }, { serviceArea: v }, true)}
            placeholder="e.g. Austin, TX and surrounding areas" placeholderTextColor={Colors.gray}
          />
        </Field>
        <Field label="Services offered" last>
          <View style={styles.chipRow}>
            {TRADES.map((tr) => {
              const on = d.services.includes(tr);
              return (
                <Pressable key={tr} onPress={() => toggleTrade(tr)} style={[styles.chip, on && styles.chipSelected]} accessibilityRole="checkbox" accessibilityState={{ checked: on }}>
                  <Text style={[styles.chipText, on && styles.chipTextSelected]}>{tr}</Text>
                </Pressable>
              );
            })}
          </View>
        </Field>
      </Card>

      <SectionLabel>Logo &amp; colors</SectionLabel>
      <Card>
        <Field label="Logo">
          <View style={styles.logoRow}>
            <SiteLogo site={d} size={56} />
            <View style={{ flex: 1, gap: Spacing.xs }}>
              <Button label={d.logoImage ? 'Replace logo' : 'Upload your logo'} variant="secondary" onPress={() => void uploadLogo()} />
              {d.logoImage ? (
                <Pressable onPress={() => change({ logoImage: '' }, { logoImage: '' })} hitSlop={6}><Text style={styles.linkText}>Remove uploaded logo</Text></Pressable>
              ) : <Text style={styles.publishDesc}>PNG, JPEG or WebP. Square works best.</Text>}
            </View>
          </View>
          {logoError ? <Text style={styles.errorText}>{logoError}</Text> : null}
          {!d.logoImage ? (
            <>
              <Text style={[styles.publishDesc, { marginTop: Spacing.sm, marginBottom: Spacing.xs }]}>No logo file? Pick a mark — or leave it blank for your initials.</Text>
              <View style={styles.chipRow}>
                {[...LOGO_OPTIONS, ''].map((opt) => (
                  <Pressable key={opt || 'initials'} onPress={() => change({ logo: opt }, { logo: opt })} style={[styles.logoChip, d.logo === opt && styles.logoChipSelected]} accessibilityLabel={opt ? `Logo ${opt}` : 'Use my initials'}>
                    <Text style={opt ? styles.logoChipText : styles.logoChipInitials}>{opt || 'Aa'}</Text>
                  </Pressable>
                ))}
              </View>
            </>
          ) : null}
        </Field>
        <Field label="Brand color">
          <SwatchRow value={d.brandColor} options={BRAND_SWATCHES} onPick={pickBrand} />
          <HexInput value={brandHex} onChange={(v) => typeHex(v, 'brand')} />
        </Field>
        <Field label="Accent color" last>
          <SwatchRow value={d.accentColor} options={ACCENT_SWATCHES} onPick={pickAccent} />
          <HexInput value={accentHex} onChange={(v) => typeHex(v, 'accent')} />
        </Field>
      </Card>

      <SectionLabel>Trust</SectionLabel>
      <Card>
        <Field label="Contractor license">
          <TextInput
            style={styles.input} value={d.license} onChangeText={(v) => change({ license: v }, { license: v }, true)}
            placeholder="e.g. WA Lic. SUMMIHA812KQ (leave blank to hide)" placeholderTextColor={Colors.gray}
          />
          <Text style={[styles.publishDesc, { marginTop: 4 }]}>Your site only says “Licensed & insured” when this is filled in.</Text>
        </Field>
        <View style={styles.publishRow}>
          <View style={{ flex: 1, paddingRight: Spacing.md }}>
            <Text style={styles.publishTitle}>Financing banner</Text>
            <Text style={styles.publishDesc}>Adds an "ask us about monthly payments" banner to your site.</Text>
          </View>
          <Switch value={d.financingEnabled} onValueChange={(v) => change({ financingEnabled: v }, { financingEnabled: v })} trackColor={{ false: Colors.line, true: Colors.navy }} thumbColor={Colors.white} accessibilityLabel="Financing banner" />
        </View>

        <Text style={[styles.fieldLabel, { marginTop: Spacing.lg }]}>Reviews</Text>
        <Text style={[styles.publishDesc, { marginBottom: Spacing.sm }]}>Up to 10 real customer reviews. Only finished ones (name + words) show.</Text>
        {d.reviews.length === 0 ? <Text style={styles.emptyText}>No reviews yet.</Text> : null}
        {d.reviews.map((r, i) => {
          const upd = (p: Partial<SiteReview>, typing = true) => setReviews(d.reviews.map((x, idx) => (idx === i ? { ...x, ...p } : x)), typing);
          return (
            <View key={i} style={[styles.socialRow, styles.socialRowBorder]}>
              <View style={styles.socialTop}>
                <View style={styles.starRow}>
                  {[1, 2, 3, 4, 5].map((n) => (
                    <Pressable key={n} onPress={() => upd({ stars: n }, false)} hitSlop={4} accessibilityRole="button" accessibilityLabel={`${n} star${n > 1 ? 's' : ''}`}>
                      <Ionicons name={n <= r.stars ? 'star' : 'star-outline'} size={18} color={Colors.accent} />
                    </Pressable>
                  ))}
                </View>
                <Pressable onPress={() => setReviews(d.reviews.filter((_, idx) => idx !== i))} hitSlop={8} accessibilityRole="button" accessibilityLabel="Remove review">
                  <Ionicons name="trash-outline" size={16} color={Colors.danger} />
                </Pressable>
              </View>
              <TextInput style={[styles.input, { marginTop: Spacing.sm }]} value={r.name} onChangeText={(v) => upd({ name: v })} placeholder="Customer name" placeholderTextColor={Colors.gray} />
              <TextInput style={[styles.input, { marginTop: Spacing.sm }]} value={r.city ?? ''} onChangeText={(v) => upd({ city: v })} placeholder="City (optional)" placeholderTextColor={Colors.gray} />
              <TextInput
                style={[styles.input, styles.multiline, { marginTop: Spacing.sm }]} value={r.text} onChangeText={(v) => upd({ text: v })}
                placeholder="What did they say?" placeholderTextColor={Colors.gray} multiline numberOfLines={3} textAlignVertical="top" maxLength={400}
              />
            </View>
          );
        })}
        {d.reviews.length < 10 ? (
          <View style={{ marginTop: d.reviews.length ? Spacing.md : 0 }}>
            <Button label="Add review" variant="secondary" onPress={() => setDraft({ ...d, reviews: [...d.reviews, { name: '', stars: 5, text: '', city: '' }] })} />
          </View>
        ) : null}
      </Card>

      <SectionLabel>Business hours</SectionLabel>
      <Card>
        {DAY_ORDER.map((day, idx) => {
          const h = d.businessHours[day] ?? { open: '9:00 AM', close: '5:00 PM' };
          const set = (p: Partial<BusinessHours[string]>, typing = false) => setHours({ ...d.businessHours, [day]: { ...h, ...p } }, typing);
          return (
            <View key={day} style={[styles.hoursRow, idx < DAY_ORDER.length - 1 && styles.hoursRowBorder]}>
              <Switch value={!h.closed} onValueChange={(open) => set({ closed: !open })} trackColor={{ true: Colors.accent, false: Colors.line }} accessibilityLabel={`Open on ${DAY_NAMES[day]}`} />
              <Text style={styles.hoursDay}>{DAY_NAMES[day]}</Text>
              {h.closed ? (
                <Text style={styles.hoursClosed}>Closed</Text>
              ) : (
                <View style={styles.hoursTimes}>
                  <TextInput style={styles.hoursInput} value={h.open} onChangeText={(v) => set({ open: v }, true)} accessibilityLabel={`${DAY_NAMES[day]} opening time`} />
                  <Text style={styles.hoursDash}>–</Text>
                  <TextInput style={styles.hoursInput} value={h.close} onChangeText={(v) => set({ close: v }, true)} accessibilityLabel={`${DAY_NAMES[day]} closing time`} />
                </View>
              )}
            </View>
          );
        })}
      </Card>

      <SectionLabel>Social links</SectionLabel>
      <Card>
        {d.socialLinks.length === 0 && <Text style={styles.emptyText}>No social links yet.</Text>}
        {d.socialLinks.map((link, i) => (
          <View key={i} style={[styles.socialRow, i < d.socialLinks.length - 1 && styles.socialRowBorder]}>
            <View style={styles.socialTop}>
              <View style={styles.platformChips}>
                {PLATFORMS.map((p) => {
                  const on = link.platform === p;
                  return (
                    <Pressable key={p} onPress={() => setSocial(d.socialLinks.map((l, idx) => (idx === i ? { ...l, platform: p } : l)))} style={[styles.platformChip, on && styles.platformChipSelected]}>
                      <Ionicons name={PLATFORM_ICON[p]} size={13} color={on ? Colors.white : Colors.slate} />
                      <Text style={[styles.platformChipText, on && styles.chipTextSelected]}>{p}</Text>
                    </Pressable>
                  );
                })}
              </View>
              <Pressable onPress={() => setSocial(d.socialLinks.filter((_, idx) => idx !== i))} hitSlop={8} accessibilityRole="button" accessibilityLabel="Remove social link">
                <Ionicons name="trash-outline" size={16} color={Colors.danger} />
              </Pressable>
            </View>
            <TextInput
              style={[styles.input, { marginTop: Spacing.sm }]} value={link.url}
              onChangeText={(v) => setSocial(d.socialLinks.map((l, idx) => (idx === i ? { ...l, url: v } : l)), true)}
              placeholder={`https://…/${link.platform.toLowerCase()}`} placeholderTextColor={Colors.gray}
              autoCapitalize="none" autoCorrect={false} keyboardType="url"
            />
          </View>
        ))}
        <View style={{ marginTop: d.socialLinks.length ? Spacing.md : 0 }}>
          <Button label="Add social link" variant="secondary" onPress={() => {
            const used = new Set(d.socialLinks.map((l) => l.platform));
            setSocial([...d.socialLinks, { platform: PLATFORMS.find((p) => !used.has(p)) ?? 'Instagram', url: '' }]);
          }} />
        </View>
      </Card>

      <View style={{ height: Spacing.xl }} />
    </ScrollView>
  );

  return (
    <View style={styles.screen} onLayout={(e) => setAreaW(e.nativeEvent.layout.width)}>
      {split ? (
        <View style={styles.split}>
          <View style={styles.splitEditor}>{editor}</View>
          <View style={styles.splitPreview}>
            <Text style={styles.previewLabel}>Live preview — what customers see</Text>
            <View style={styles.previewFrame}>{preview}</View>
          </View>
        </View>
      ) : (
        <>
          <View style={styles.segment} accessibilityRole="tablist">
            {(['edit', 'preview'] as const).map((m) => (
              <Pressable key={m} onPress={() => setMode(m)} style={[styles.segBtn, mode === m && styles.segBtnOn]} accessibilityRole="tab" accessibilityState={{ selected: mode === m }}>
                <Ionicons name={m === 'edit' ? 'create-outline' : 'eye-outline'} size={15} color={mode === m ? Colors.white : Colors.slate} />
                <Text style={[styles.segText, mode === m && styles.segTextOn]}>{m === 'edit' ? 'Edit' : 'Preview'}</Text>
              </Pressable>
            ))}
            <SaveBadge state={save} />
          </View>
          <View style={{ flex: 1 }}>{mode === 'edit' ? editor : preview}</View>
        </>
      )}
    </View>
  );
}

/** Stand-in for the request form inside the preview — looks like the real one, submits nothing. */
function PreviewForm({ site }: { site: SiteData }) {
  return (
    <View>
      <Text style={pf.title}>Tell us what you need</Text>
      {['Your name', 'Phone number', 'Service address'].map((l) => (
        <View key={l}><Text style={pf.label}>{l}</Text><View style={pf.box} /></View>
      ))}
      <View style={[pf.btn, { backgroundColor: site.accentColor || '#D9631E' }]}><Text style={pf.btnText}>Request service</Text></View>
      <Text style={pf.note}>Preview — on your live site, requests land in your inbox.</Text>
    </View>
  );
}
const pf = StyleSheet.create({
  title: { fontSize: 20, fontWeight: '900', color: '#16213A', marginBottom: 4 },
  label: { fontSize: 13, fontWeight: '700', color: '#16213A', marginTop: 14, marginBottom: 6 },
  box: { height: 44, borderWidth: 1, borderColor: '#D9D4C8', borderRadius: 10, backgroundColor: '#FFFFFF' },
  btn: { marginTop: 20, borderRadius: 999, paddingVertical: 15, alignItems: 'center' },
  btnText: { color: '#FFFFFF', fontWeight: '800', fontSize: 16 },
  note: { fontSize: 12, color: '#5A6478', textAlign: 'center', marginTop: 10 },
});

function SaveBadge({ state }: { state: SaveState }) {
  if (state === 'idle') return null;
  const label = state === 'saving' ? 'Saving…' : state === 'saved' ? 'Saved' : 'Not saved';
  const color = state === 'error' ? Colors.danger : state === 'saved' ? Colors.success : Colors.slate;
  return (
    <View style={styles.saveBadge} accessibilityLiveRegion="polite">
      <Ionicons name={state === 'saved' ? 'checkmark-circle' : state === 'error' ? 'alert-circle' : 'cloud-upload-outline'} size={14} color={color} />
      <Text style={[styles.saveText, { color }]}>{label}</Text>
    </View>
  );
}

function Field({ label, children, last }: { label: string; children: React.ReactNode; last?: boolean }) {
  return (
    <View style={!last ? styles.fieldSpacing : undefined}>
      <Text style={styles.fieldLabel}>{label}</Text>
      {children}
    </View>
  );
}

function HexInput({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  return (
    <View style={styles.hexRow}>
      <View style={[styles.hexPreview, { backgroundColor: HEX_RE.test(value.trim()) ? value.trim() : Colors.line }]} />
      <TextInput style={styles.hexInput} value={value} onChangeText={onChange} placeholder="#16213A" placeholderTextColor={Colors.gray} autoCapitalize="characters" autoCorrect={false} maxLength={7} />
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

  split: { flex: 1, flexDirection: 'row' },
  splitEditor: { width: 540, borderRightWidth: 1, borderRightColor: Colors.line },
  splitPreview: { flex: 1, padding: Spacing.md, backgroundColor: Colors.line },
  previewLabel: { fontSize: FontSizes.xs, fontWeight: '800', color: Colors.slate, textTransform: 'uppercase', letterSpacing: 0.6, marginBottom: Spacing.sm },
  previewFrame: { flex: 1, borderRadius: Radius.lg, overflow: 'hidden', backgroundColor: Colors.white },

  segment: { flexDirection: 'row', alignItems: 'center', gap: Spacing.xs, paddingHorizontal: Spacing.lg, paddingVertical: Spacing.sm, borderBottomWidth: 1, borderBottomColor: Colors.line, backgroundColor: Colors.paper },
  segBtn: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: Spacing.md, paddingVertical: 8, borderRadius: Radius.pill, borderWidth: 1, borderColor: Colors.line, backgroundColor: Colors.white },
  segBtnOn: { backgroundColor: Colors.navy, borderColor: Colors.navy },
  segText: { fontSize: FontSizes.sm, fontWeight: '700', color: Colors.slate },
  segTextOn: { color: Colors.white },

  topRow: { flexDirection: 'row', alignItems: 'center', marginBottom: Spacing.md, gap: Spacing.md },
  urlLabel: { fontSize: FontSizes.xs, fontWeight: '700', color: Colors.slate },
  url: { fontSize: FontSizes.sm, fontWeight: '700', color: Colors.info, marginTop: 2 },
  saveBadge: { flexDirection: 'row', alignItems: 'center', gap: 4, marginLeft: 'auto' },
  saveText: { fontSize: FontSizes.xs, fontWeight: '700' },

  aiBox: { backgroundColor: Colors.paper, borderRadius: Radius.md, padding: Spacing.md, marginBottom: Spacing.md, borderWidth: 1, borderColor: Colors.line },
  aiHead: { flexDirection: 'row', gap: Spacing.sm, alignItems: 'flex-start' },
  aiTitle: { fontSize: FontSizes.sm, fontWeight: '800', color: Colors.ink },
  aiBtns: { flexDirection: 'row', alignItems: 'center', gap: Spacing.md, marginTop: Spacing.sm },
  aiNote: { flexDirection: 'row', alignItems: 'center', gap: Spacing.md, marginTop: Spacing.sm },
  linkText: { color: Colors.info, fontWeight: '700', fontSize: FontSizes.xs },
  errorText: { color: Colors.danger, fontSize: FontSizes.xs, marginTop: 4 },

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

  logoRow: { flexDirection: 'row', alignItems: 'center', gap: Spacing.md },
  logoChip: { width: 38, height: 38, borderRadius: Radius.sm, borderWidth: 1, borderColor: Colors.line, alignItems: 'center', justifyContent: 'center', backgroundColor: Colors.white },
  logoChipSelected: { borderColor: Colors.accent, borderWidth: 2 },
  logoChipText: { fontSize: 17 },
  logoChipInitials: { fontSize: FontSizes.xs, fontWeight: '900', color: Colors.slate },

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

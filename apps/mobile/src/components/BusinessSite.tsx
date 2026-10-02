/**
 * The tenant's public business website — one renderer for the live page (/site/[slug]) AND the editor's live
 * preview (website.tsx), so what the owner sees while editing is exactly what customers get.
 *
 * Kapil, Oct 1: "There is no logo. The created site is very bland" vs the prototype business-site.html. This is the
 * prototype's layout made real and responsive: sticky bar (logo · name · phone · Request service), a full hero
 * (eyebrow, headline, sub, two CTAs, trust row), a services strip, service cards, why-us, the financing banner,
 * reviews, a dark contact band with the request form, and a footer.
 *
 * Honesty rules (the site speaks for a real business): "Licensed & insured" only when the owner entered a license;
 * the financing banner only says "ask us" (no pre-approval widget until Wisetack is live); reviews only when the
 * owner entered them; nothing about card payments, which aren't switched on for every shop. Empty fields fall back
 * to plain, true sentences built from the business's own trades and area — never lorem ipsum, never invented facts.
 *
 * Customer-facing: fixed palette (the business's brand + accent), deliberately NOT the app's dark mode.
 */
import Ionicons from '@expo/vector-icons/Ionicons';
import React, { useRef } from 'react';
import { Image, Linking, Platform, Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View } from 'react-native';

export interface BusinessHoursDay { open: string; close: string; closed?: boolean }
export type BusinessHours = Record<string, BusinessHoursDay>;
export interface SocialLink { platform: string; url: string }
export interface SiteReview { name: string; stars: number; text: string; city?: string }

export interface SiteData {
  slug: string;
  businessName: string;
  tagline: string;
  about: string;
  phone: string;
  serviceArea: string;
  services: string[];
  logo: string;
  /** 0032: uploaded raster logo (data URL) — wins over `logo` (emoji/initials). */
  logoImage?: string;
  brandColor: string;
  accentColor: string;
  businessHours: BusinessHours;
  socialLinks: SocialLink[];
  reviews: SiteReview[];
  license: string;
  financingEnabled: boolean;
}

type IconName = keyof typeof Ionicons.glyphMap;

const INK = '#16213A';
const SLATE = '#5A6478';
const PAPER = '#F6F4EF';
const LINE = '#E6E1D6';
const WHITE = '#FFFFFF';

export const SERVICE_DETAIL: Record<string, { icon: IconName; title: string; blurb: string; items: string[] }> = {
  HVAC: {
    icon: 'snow-outline', title: 'Heating & Cooling',
    blurb: 'Keep your home comfortable year-round with fast, reliable heating and cooling service.',
    items: ['AC & furnace repair', 'New system installs & replacements', 'Tune-ups & seasonal maintenance', 'Thermostats & indoor air quality'],
  },
  Plumbing: {
    icon: 'water-outline', title: 'Plumbing',
    blurb: 'Leaks, clogs, water heaters and fixtures — handled properly the first time.',
    items: ['Leak detection & pipe repair', 'Water heater install & service', 'Drain cleaning', 'Fixture & shut-off replacement'],
  },
  Electrical: {
    icon: 'flash-outline', title: 'Electrical',
    blurb: 'Safe, code-compliant electrical work, from a dead outlet to a panel upgrade.',
    items: ['Panel upgrades & rewiring', 'Outlets, switches & fixtures', 'EV charger installation', 'Troubleshooting & safety checks'],
  },
  General: {
    icon: 'construct-outline', title: 'Repairs & Maintenance',
    blurb: 'General repairs and upkeep to keep your property in great shape.',
    items: ['Repairs & installations', 'Maintenance visits', 'Inspections & estimates', 'Seasonal servicing'],
  },
};
export function serviceDetail(trade: string) {
  return SERVICE_DETAIL[trade] ?? {
    icon: 'build-outline' as IconName, title: trade,
    blurb: `${trade} service from a local team that quotes before it starts.`,
    items: ['Repairs & installs', 'Upfront quotes', 'Scheduled visits', 'Follow-up you can count on'],
  };
}
const TRADE_WORD: Record<string, string> = { HVAC: 'heating & cooling', Plumbing: 'plumbing', Electrical: 'electrical', General: 'home repair' };

function joinList(xs: string[], and = '&'): string {
  return xs.length <= 1 ? xs.join('') : `${xs.slice(0, -1).join(', ')} ${and} ${xs[xs.length - 1]}`;
}
/** Headline/sub when the owner hasn't written them yet — true, specific, no claims. */
export function siteFallbacks(site: Pick<SiteData, 'businessName' | 'services' | 'serviceArea'>) {
  const work = joinList(site.services.map((s) => TRADE_WORD[s] ?? s.toLowerCase()), 'and') || 'home services';
  const where = site.serviceArea ? ` in ${site.serviceArea}` : '';
  return {
    headline: `${work.charAt(0).toUpperCase()}${work.slice(1)} you can count on${where}.`,
    sub: `${site.businessName} quotes upfront, texts you when we're on the way, and sends your invoice and receipt the same day.`,
  };
}

function initials(name: string): string {
  const w = name.replace(/[^A-Za-z0-9 ]/g, ' ').trim().split(/\s+/).filter(Boolean);
  return ((w[0]?.[0] ?? '') + (w[1]?.[0] ?? '')).toUpperCase() || '•';
}

/** The business's mark: uploaded logo › emoji/initials the owner picked › monogram of the name. */
export function SiteLogo({ site, size = 40, onDark = false }: { site: Pick<SiteData, 'logo' | 'logoImage' | 'businessName' | 'brandColor'>; size?: number; onDark?: boolean }) {
  const r = Math.round(size * 0.24);
  if (site.logoImage) {
    return <Image source={{ uri: site.logoImage }} style={{ width: size, height: size, borderRadius: r, backgroundColor: WHITE }} resizeMode="contain" accessibilityLabel={`${site.businessName} logo`} />;
  }
  const mark = site.logo || initials(site.businessName);
  const isEmoji = /\p{Extended_Pictographic}/u.test(mark);
  return (
    <View style={{ width: size, height: size, borderRadius: r, alignItems: 'center', justifyContent: 'center', backgroundColor: onDark ? 'rgba(255,255,255,0.14)' : site.brandColor }}>
      <Text style={{ color: WHITE, fontWeight: '900', fontSize: isEmoji ? size * 0.5 : size * 0.38 }}>{mark}</Text>
    </View>
  );
}

const SOCIAL_ICON: Record<string, IconName> = {
  Instagram: 'logo-instagram', Facebook: 'logo-facebook', Google: 'logo-google', Yelp: 'star', X: 'logo-twitter', TikTok: 'logo-tiktok', YouTube: 'logo-youtube',
};
const DAY_ORDER = [1, 2, 3, 4, 5, 6, 0];
const DAY_NAMES: Record<number, string> = { 0: 'Sun', 1: 'Mon', 2: 'Tue', 3: 'Wed', 4: 'Thu', 5: 'Fri', 6: 'Sat' };

/** "Mon–Fri 8:00 AM–5:00 PM · Sat 9–1" style summary of the week. */
function hoursSummary(h: BusinessHours): string | null {
  const open = DAY_ORDER.filter((d) => h[String(d)] && !h[String(d)].closed);
  if (open.length === 0) return null;
  const groups: { days: number[]; label: string }[] = [];
  for (const d of open) {
    const label = `${h[String(d)].open}–${h[String(d)].close}`;
    const last = groups[groups.length - 1];
    const prev = last?.days[last.days.length - 1];
    if (last && last.label === label && DAY_ORDER.indexOf(d) === DAY_ORDER.indexOf(prev!) + 1) last.days.push(d);
    else groups.push({ days: [d], label });
  }
  return groups.map((g) => `${DAY_NAMES[g.days[0]]}${g.days.length > 1 ? `–${DAY_NAMES[g.days[g.days.length - 1]]}` : ''} ${g.label}`).join(' · ');
}

export interface BusinessSiteProps {
  site: SiteData;
  /** The request-service form (the live page passes the real one; the editor preview passes a stand-in). */
  form: React.ReactNode;
  /** Force a layout width (editor preview pane); defaults to the window. */
  width?: number;
}

export function BusinessSite({ site, form, width }: BusinessSiteProps) {
  const win = useWindowDimensions();
  const w = width ?? win.width;
  const wide = w >= 860;
  const scroll = useRef<ScrollView>(null);
  const y = useRef<Record<string, number>>({});
  const go = (k: string) => scroll.current?.scrollTo({ y: Math.max(0, (y.current[k] ?? 0) - 64), animated: true });
  const mark = (k: string) => (e: { nativeEvent: { layout: { y: number } } }) => { y.current[k] = e.nativeEvent.layout.y; };

  const brand = site.brandColor || INK;
  const accent = site.accentColor || '#D9631E';
  const fb = siteFallbacks(site);
  const headline = site.tagline.trim() || fb.headline;
  const aboutSentences = site.about.trim() ? site.about.trim().split(/(?<=[.!?])\s+/) : [];
  const sub = aboutSentences.length ? aboutSentences.slice(0, 2).join(' ') : fb.sub;
  /** what the hero didn't already say — never print the same sentences twice */
  const aboutRest = aboutSentences.slice(2).join(' ');
  const hours = hoursSummary(site.businessHours ?? {});
  const trust = [
    site.license ? 'Licensed & insured' : null,
    'Upfront quotes you approve',
    'Text updates when we’re on the way',
    site.financingEnabled ? 'Monthly payments available' : null,
  ].filter(Boolean) as string[];
  const why: { icon: IconName; title: string; body: string }[] = [
    { icon: 'pricetag-outline', title: 'Upfront pricing', body: 'You see and approve the price before any work begins — no surprise bills.' },
    { icon: 'chatbubble-ellipses-outline', title: 'Real-time updates', body: 'A text when we’re on the way, and your invoice and receipt the same day.' },
    site.license
      ? { icon: 'ribbon-outline', title: 'Licensed pros', body: `Licensed and insured — ${site.license}.` }
      : { icon: 'home-outline', title: 'Respect for your home', body: 'We show up on time, explain the work, and clean up after ourselves.' },
    site.financingEnabled
      ? { icon: 'card-outline', title: 'Flexible payments', body: 'Bigger job? Ask us about splitting it into monthly payments.' }
      : { icon: 'call-outline', title: 'Easy to reach', body: site.phone ? `Call or text ${site.phone} — a real person answers.` : 'Request service online and we’ll follow up fast.' },
  ];
  const pad = wide ? 56 : 20;
  const year = new Date().getFullYear();

  const Cta = ({ dark = false }: { dark?: boolean }) => (
    <View style={[s.ctaRow, !wide && { flexDirection: 'column', alignItems: 'stretch' }]}>
      <Pressable style={[s.btn, { backgroundColor: accent }]} onPress={() => go('contact')} accessibilityRole="button">
        <Text style={s.btnText}>Request service →</Text>
      </Pressable>
      {site.phone ? (
        <Pressable style={[s.btn, s.btnGhost, dark && { borderColor: 'rgba(255,255,255,0.45)' }]} onPress={() => void Linking.openURL(`tel:${site.phone.replace(/[^+\d]/g, '')}`)} accessibilityRole="link">
          <Ionicons name="call" size={15} color={WHITE} />
          <Text style={s.btnText}>Call {site.phone}</Text>
        </Pressable>
      ) : null}
    </View>
  );

  return (
    <View style={s.root}>
      {/* sticky bar */}
      <View style={[s.bar, { paddingHorizontal: pad }]}>
        <Pressable style={s.barBrand} onPress={() => scroll.current?.scrollTo({ y: 0, animated: true })} accessibilityRole="link">
          <SiteLogo site={site} size={34} />
          <Text style={s.barName} numberOfLines={1}>{site.businessName}</Text>
        </Pressable>
        {wide ? (
          <View style={s.barLinks}>
            {site.services.length > 0 ? <Pressable onPress={() => go('services')}><Text style={s.barLink}>Services</Text></Pressable> : null}
            <Pressable onPress={() => go('why')}><Text style={s.barLink}>Why us</Text></Pressable>
            {site.reviews.length > 0 ? <Pressable onPress={() => go('reviews')}><Text style={s.barLink}>Reviews</Text></Pressable> : null}
            <Pressable onPress={() => go('contact')}><Text style={s.barLink}>Contact</Text></Pressable>
          </View>
        ) : null}
        <View style={s.barRight}>
          {wide && site.phone ? <Text style={s.barPhone}>{site.phone}</Text> : null}
          <Pressable style={[s.barBtn, { backgroundColor: accent }]} onPress={() => go('contact')} accessibilityRole="button">
            <Text style={s.barBtnText}>{wide ? 'Request service' : 'Book'}</Text>
          </Pressable>
        </View>
      </View>

      <ScrollView ref={scroll} style={s.scroll} contentContainerStyle={{ flexGrow: 1 }}>
        {/* hero */}
        <View style={[s.hero, { backgroundColor: brand, paddingHorizontal: pad, paddingVertical: wide ? 72 : 40 }]}>
          {/* soft accent glow, as in the prototype — decoration only */}
          <View pointerEvents="none" style={[s.glow, { backgroundColor: accent, width: wide ? 520 : 300, height: wide ? 520 : 300, right: wide ? -140 : -160, top: wide ? -200 : -170 }]} />
          <View pointerEvents="none" style={[s.glow, { backgroundColor: accent, opacity: Platform.OS === 'web' ? 0.18 : 0.05, width: wide ? 760 : 420, height: wide ? 760 : 420, right: wide ? -260 : -240, top: wide ? -320 : -250 }]} />
          <View style={[s.inner, wide && { maxWidth: 1040 }]}>
            <View style={{ maxWidth: 640 }}>
              <Text style={[s.eyebrow, { color: accent }]}>{[site.serviceArea, joinList(site.services)].filter(Boolean).join(' · ') || site.businessName}</Text>
              <Text style={[s.h1, { fontSize: wide ? 46 : 32, lineHeight: wide ? 52 : 38 }]}>{headline}</Text>
              <Text style={s.heroSub}>{sub}</Text>
              <Cta dark />
              <View style={s.trustRow}>
                {trust.map((t) => (
                  <View key={t} style={s.trustItem}>
                    <View style={[s.dot, { backgroundColor: accent }]} />
                    <Text style={s.trustText}>{t}</Text>
                  </View>
                ))}
              </View>
            </View>
          </View>
        </View>

        {/* services strip */}
        {site.services.length > 0 ? (
          <View style={[s.strip, { paddingHorizontal: pad }]}>
            {site.services.map((sv) => (
              <View key={sv} style={s.stripItem}>
                <Ionicons name={serviceDetail(sv).icon} size={15} color={WHITE} />
                <Text style={s.stripText}>{serviceDetail(sv).title}</Text>
              </View>
            ))}
          </View>
        ) : null}

        {/* services */}
        {site.services.length > 0 ? (
          <View style={[s.section, { paddingHorizontal: pad }]} onLayout={mark('services')}>
            <View style={[s.inner, wide && { maxWidth: 1040 }]}>
              <Text style={[s.kicker, { color: accent }]}>What we do</Text>
              <Text style={s.h2}>{site.services.length === 1 ? `${serviceDetail(site.services[0]).title}, done right.` : `${site.services.length} trades, one trusted team.`}</Text>
              {aboutRest ? <Text style={s.lead}>{aboutRest}</Text> : null}
              <View style={[s.grid, wide && { flexDirection: 'row', flexWrap: 'wrap' }]}>
                {site.services.map((sv) => {
                  const d = serviceDetail(sv);
                  return (
                    <View key={sv} style={[s.card, wide && { width: site.services.length >= 3 ? '31.5%' : '48.5%' }]}>
                      <View style={[s.cardIcon, { backgroundColor: accent + '1A' }]}><Ionicons name={d.icon} size={22} color={accent} /></View>
                      <Text style={s.cardTitle}>{d.title}</Text>
                      <Text style={s.cardBody}>{d.blurb}</Text>
                      {d.items.map((it) => (
                        <View key={it} style={s.bullet}><Text style={[s.bulletDot, { color: accent }]}>•</Text><Text style={s.bulletText}>{it}</Text></View>
                      ))}
                    </View>
                  );
                })}
              </View>
            </View>
          </View>
        ) : null}

        {/* why us */}
        <View style={[s.section, { backgroundColor: WHITE, paddingHorizontal: pad }]} onLayout={mark('why')}>
          <View style={[s.inner, wide && { maxWidth: 1040 }]}>
            <Text style={[s.kicker, { color: accent }]}>Why homeowners choose us</Text>
            <Text style={s.h2}>No surprises. Just good work.</Text>
            <View style={[s.grid, wide && { flexDirection: 'row' }]}>
              {why.map((x) => (
                <View key={x.title} style={[s.why, wide && { flex: 1 }]}>
                  <Ionicons name={x.icon} size={24} color={accent} />
                  <Text style={s.whyTitle}>{x.title}</Text>
                  <Text style={s.cardBody}>{x.body}</Text>
                </View>
              ))}
            </View>
          </View>
        </View>

        {/* financing */}
        {site.financingEnabled ? (
          <View style={[s.section, { paddingHorizontal: pad }]}>
            <View style={[s.inner, wide && { maxWidth: 1040 }, s.finance, { backgroundColor: accent }, wide && { flexDirection: 'row', alignItems: 'center' }]}>
              <View style={{ flex: 1 }}>
                <Text style={s.financeKicker}>Pay over time</Text>
                <Text style={[s.h2, { color: WHITE }]}>Big repair? Ask about monthly payments.</Text>
                <Text style={[s.heroSub, { marginBottom: 0 }]}>Tell us when you request service and we’ll walk you through your options before any work starts.</Text>
              </View>
              <Pressable style={[s.btn, { backgroundColor: INK, marginTop: wide ? 0 : 16 }]} onPress={() => go('contact')}>
                <Text style={s.btnText}>Ask about payments</Text>
              </Pressable>
            </View>
          </View>
        ) : null}

        {/* reviews */}
        {site.reviews.length > 0 ? (
          <View style={[s.section, { paddingHorizontal: pad }]} onLayout={mark('reviews')}>
            <View style={[s.inner, wide && { maxWidth: 1040 }]}>
              <Text style={[s.kicker, { color: accent }]}>Reviews</Text>
              <Text style={s.h2}>{site.serviceArea ? `Trusted across ${site.serviceArea.split(',')[0]}.` : 'What customers say.'}</Text>
              <View style={[s.grid, wide && { flexDirection: 'row', flexWrap: 'wrap' }]}>
                {site.reviews.map((r, i) => (
                  <View key={i} style={[s.card, wide && { width: '31.5%' }]}>
                    <Text style={{ color: accent, fontSize: 16, letterSpacing: 2 }}>{'★'.repeat(r.stars)}{'☆'.repeat(5 - r.stars)}</Text>
                    <Text style={s.quote}>“{r.text}”</Text>
                    <View style={s.reviewer}>
                      <View style={[s.avatar, { backgroundColor: brand }]}><Text style={s.avatarText}>{initials(r.name)}</Text></View>
                      <View><Text style={s.reviewerName}>{r.name}</Text>{r.city ? <Text style={s.reviewerCity}>{r.city}</Text> : null}</View>
                    </View>
                  </View>
                ))}
              </View>
            </View>
          </View>
        ) : null}

        {/* contact */}
        <View style={[s.contact, { backgroundColor: brand, paddingHorizontal: pad }]} onLayout={mark('contact')}>
          <View style={[s.inner, wide && { maxWidth: 1040, flexDirection: 'row', gap: 48 }]}>
            <View style={[wide && { flex: 1 }, { marginBottom: 24 }]}>
              <Text style={[s.kicker, { color: accent }]}>Get in touch</Text>
              <Text style={[s.h2, { color: WHITE }]}>Request service</Text>
              <Text style={s.heroSub}>Tell us what's going on and we'll follow up fast.</Text>
              {site.phone ? <ContactRow icon="call-outline" title={site.phone} sub="Call or text" onPress={() => void Linking.openURL(`tel:${site.phone.replace(/[^+\d]/g, '')}`)} /> : null}
              {site.serviceArea ? <ContactRow icon="location-outline" title={site.serviceArea} sub="Service area" /> : null}
              {hours ? <ContactRow icon="time-outline" title={hours} sub="Hours" /> : null}
            </View>
            <View style={[s.formCard, wide && { flex: 1 }]}>{form}</View>
          </View>
        </View>

        {/* footer */}
        <View style={[s.footer, { paddingHorizontal: pad }]}>
          <View style={[s.inner, wide && { maxWidth: 1040 }]}>
            <View style={s.footerTop}>
              <View style={s.barBrand}>
                <SiteLogo site={site} size={30} onDark />
                <Text style={[s.barName, { color: WHITE }]}>{site.businessName}</Text>
              </View>
              <View style={s.socials}>
                {site.socialLinks.filter((l) => /^https?:\/\//i.test(l.url)).map((l) => (
                  <Pressable key={l.platform} style={s.social} onPress={() => void Linking.openURL(l.url)} accessibilityLabel={l.platform}>
                    <Ionicons name={SOCIAL_ICON[l.platform] ?? 'globe-outline'} size={16} color={WHITE} />
                  </Pressable>
                ))}
              </View>
            </View>
            <View style={s.footerBottom}>
              <Text style={s.footerText}>© {year} {[site.businessName, site.license, site.serviceArea].filter(Boolean).join(' · ')}</Text>
              <Text style={s.footerText}>Powered by <Text style={{ color: WHITE, fontWeight: '800' }}>Payrocket</Text></Text>
            </View>
          </View>
        </View>
      </ScrollView>
    </View>
  );
}

function ContactRow({ icon, title, sub, onPress }: { icon: IconName; title: string; sub: string; onPress?: () => void }) {
  const body = (
    <View style={s.contactRow}>
      <View style={s.contactIcon}><Ionicons name={icon} size={18} color={WHITE} /></View>
      <View style={{ flex: 1 }}><Text style={s.contactTitle}>{title}</Text><Text style={s.contactSub}>{sub}</Text></View>
    </View>
  );
  return onPress ? <Pressable onPress={onPress} accessibilityRole="link">{body}</Pressable> : body;
}

const s = StyleSheet.create({
  root: { flex: 1, backgroundColor: PAPER },
  scroll: { flex: 1 },
  inner: { width: '100%', alignSelf: 'center' },
  bar: { height: 64, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', backgroundColor: WHITE, borderBottomWidth: 1, borderBottomColor: LINE, gap: 16 },
  barBrand: { flexDirection: 'row', alignItems: 'center', gap: 10, flexShrink: 1 },
  barName: { fontSize: 16, fontWeight: '800', color: INK, flexShrink: 1 },
  barLinks: { flexDirection: 'row', gap: 24 },
  barLink: { fontSize: 14, fontWeight: '600', color: SLATE },
  barRight: { flexDirection: 'row', alignItems: 'center', gap: 16 },
  barPhone: { fontSize: 14, fontWeight: '700', color: INK },
  barBtn: { borderRadius: 999, paddingHorizontal: 18, paddingVertical: 10 },
  barBtnText: { color: WHITE, fontWeight: '800', fontSize: 14 },
  hero: { overflow: 'hidden', position: 'relative' },
  glow: { position: 'absolute', borderRadius: 999, opacity: Platform.OS === 'web' ? 0.35 : 0.07, ...(Platform.OS === 'web' ? ({ filter: 'blur(90px)' } as object) : {}) },
  eyebrow: { fontSize: 12, fontWeight: '800', letterSpacing: 1.2, textTransform: 'uppercase', marginBottom: 12 },
  h1: { color: WHITE, fontWeight: '900', letterSpacing: -0.5 },
  heroSub: { color: 'rgba(255,255,255,0.85)', fontSize: 17, lineHeight: 26, marginTop: 16, marginBottom: 8 },
  ctaRow: { flexDirection: 'row', gap: 12, marginTop: 20 },
  btn: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, borderRadius: 999, paddingHorizontal: 22, paddingVertical: 14 },
  btnGhost: { backgroundColor: 'transparent', borderWidth: 1.5, borderColor: 'rgba(255,255,255,0.45)' },
  btnText: { color: WHITE, fontWeight: '800', fontSize: 15 },
  trustRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 18, marginTop: 24 },
  trustItem: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  dot: { width: 7, height: 7, borderRadius: 4 },
  trustText: { color: 'rgba(255,255,255,0.9)', fontSize: 13, fontWeight: '600' },
  strip: { backgroundColor: '#1E2B4A', paddingVertical: 16, flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', gap: 28 },
  stripItem: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  stripText: { color: WHITE, fontWeight: '700', fontSize: 14 },
  section: { paddingVertical: 56 },
  kicker: { fontSize: 12, fontWeight: '800', letterSpacing: 1.2, textTransform: 'uppercase', marginBottom: 8 },
  h2: { fontSize: 30, fontWeight: '900', color: INK, letterSpacing: -0.3, marginBottom: 12 },
  lead: { fontSize: 16, lineHeight: 25, color: SLATE, maxWidth: 640, marginBottom: 8 },
  grid: { gap: 16, marginTop: 20, justifyContent: 'space-between' },
  card: { backgroundColor: WHITE, borderRadius: 16, padding: 24, borderWidth: 1, borderColor: LINE },
  cardIcon: { width: 44, height: 44, borderRadius: 12, alignItems: 'center', justifyContent: 'center', marginBottom: 14 },
  cardTitle: { fontSize: 18, fontWeight: '800', color: INK, marginBottom: 6 },
  cardBody: { fontSize: 14, lineHeight: 21, color: SLATE },
  bullet: { flexDirection: 'row', gap: 8, marginTop: 8 },
  bulletDot: { fontWeight: '900' },
  bulletText: { fontSize: 14, color: INK, flex: 1 },
  why: { paddingVertical: 8, gap: 8 },
  whyTitle: { fontSize: 16, fontWeight: '800', color: INK },
  finance: { borderRadius: 20, padding: 32, gap: 16 },
  financeKicker: { color: 'rgba(255,255,255,0.85)', fontSize: 12, fontWeight: '800', letterSpacing: 1.2, textTransform: 'uppercase', marginBottom: 6 },
  quote: { fontSize: 15, lineHeight: 23, color: INK, marginTop: 10 },
  reviewer: { flexDirection: 'row', alignItems: 'center', gap: 10, marginTop: 16 },
  avatar: { width: 36, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center' },
  avatarText: { color: WHITE, fontWeight: '800', fontSize: 13 },
  reviewerName: { fontWeight: '800', color: INK, fontSize: 14 },
  reviewerCity: { color: SLATE, fontSize: 13 },
  contact: { paddingVertical: 56 },
  contactRow: { flexDirection: 'row', alignItems: 'center', gap: 14, marginTop: 18 },
  contactIcon: { width: 40, height: 40, borderRadius: 10, backgroundColor: 'rgba(255,255,255,0.12)', alignItems: 'center', justifyContent: 'center' },
  contactTitle: { color: WHITE, fontWeight: '700', fontSize: 15 },
  contactSub: { color: 'rgba(255,255,255,0.7)', fontSize: 13 },
  formCard: { backgroundColor: WHITE, borderRadius: 16, padding: 24 },
  footer: { backgroundColor: '#0E1526', paddingVertical: 32 },
  footerTop: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 16 },
  socials: { flexDirection: 'row', gap: 10 },
  social: { width: 36, height: 36, borderRadius: 10, backgroundColor: 'rgba(255,255,255,0.1)', alignItems: 'center', justifyContent: 'center' },
  footerBottom: { flexDirection: 'row', justifyContent: 'space-between', flexWrap: 'wrap', gap: 12, marginTop: 24, paddingTop: 20, borderTopWidth: 1, borderTopColor: 'rgba(255,255,255,0.1)' },
  footerText: { color: 'rgba(255,255,255,0.6)', fontSize: 13 },
});

// The desktop / wide-layout left navigation — ported from the prototype's
// SidebarNav (the design source of truth). On phones the bottom tab bar is
// used unchanged; at >= 768px the root _layout renders this as a PERSISTENT
// rail beside the navigator, so pushed screens (Team, Reports, a job) never
// cover it. Primary destinations mirror the tab bar one-for-one; the tab
// bar's "More" is not repeated here — its contents are the Manage section.
import Ionicons from '@expo/vector-icons/Ionicons';
import { usePathname, useRouter } from 'expo-router';
import React from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';

import { useSession, useSessionStore } from '@/lib/session-context';
import { Colors, FontSizes, Radius, Spacing } from '@/lib/theme';

type IconName = keyof typeof Ionicons.glyphMap;
interface Item { label: string; icon: IconName; path: string }

const PRIMARY_STAFF: Item[] = [
  { label: 'Home', icon: 'home', path: '/home' },
  { label: 'Leads', icon: 'flash', path: '/leads' },
  { label: 'Agent', icon: 'hardware-chip', path: '/agent' },
  { label: 'Jobs', icon: 'hammer', path: '/jobs' },
  { label: 'Customers', icon: 'people', path: '/customers' },
  { label: 'Money', icon: 'cash', path: '/money' },
];
const PRIMARY_TECH: Item[] = [
  { label: 'Home', icon: 'home', path: '/home' },
  { label: 'Jobs', icon: 'hammer', path: '/jobs' },
];

const MANAGE_STAFF: Item[] = [
  { label: 'Team & crews', icon: 'people-circle-outline', path: '/team' },
  { label: 'Price book', icon: 'pricetags-outline', path: '/pricebook' },
  { label: 'Reports', icon: 'bar-chart-outline', path: '/reports' },
  { label: 'Activity trail', icon: 'list-outline', path: '/activity' },
  { label: 'Trust settings', icon: 'options-outline', path: '/agent-settings' },
];
// Editing the public site is owner-only server-side (site.update); only the
// owner gets the nav entry, same convention as the owner-only crew rules.
const MANAGE_OWNER: Item[] = [
  { label: 'Website', icon: 'globe-outline', path: '/website' },
];
const MANAGE_EVERYONE: Item[] = [
  { label: 'My hours', icon: 'time-outline', path: '/timesheets' },
];

function NavRow({ item, active, onPress }: { item: Item; active: boolean; onPress: () => void }) {
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="link"
      accessibilityLabel={item.label}
      style={({ pressed }) => [styles.row, active && styles.rowActive, pressed && !active && styles.rowPressed]}
    >
      <Ionicons name={item.icon} size={18} color={active ? Colors.accent : Colors.slate} />
      <Text style={[styles.rowLabel, active && styles.rowLabelActive]} numberOfLines={1}>{item.label}</Text>
    </Pressable>
  );
}

export function SidebarNav() {
  const session = useSession();
  const store = useSessionStore();
  const router = useRouter();
  const pathname = usePathname();

  const isTech = session.actor?.role === 'technician';
  const primary = isTech ? PRIMARY_TECH : PRIMARY_STAFF;
  const isOwner = session.actor?.role === 'owner';
  const manage = isTech
    ? MANAGE_EVERYONE
    : [...(isOwner ? MANAGE_OWNER : []), ...MANAGE_STAFF, ...MANAGE_EVERYONE];

  const isActive = (path: string) => pathname === path || pathname.startsWith(`${path}/`);

  return (
    <View style={styles.sidebar}>
      <ScrollView contentContainerStyle={styles.scrollContent}>
        <View style={styles.logoRow}>
          <Ionicons name="rocket" size={20} color={Colors.accent} />
          <Text style={styles.logoWord}>Payrocket</Text>
        </View>

        <View style={styles.primaryGroup}>
          {primary.map((item) => (
            <NavRow key={item.path} item={item} active={isActive(item.path)} onPress={() => router.push(item.path as never)} />
          ))}
        </View>

        <View style={styles.section}>
          <Text style={styles.sectionLabel}>Manage</Text>
          {manage.map((item) => (
            <NavRow key={item.path} item={item} active={isActive(item.path)} onPress={() => router.push(item.path as never)} />
          ))}
        </View>
      </ScrollView>

      <View style={styles.brandRow}>
        <View style={styles.brandText}>
          <Text style={styles.brandName} numberOfLines={1}>{session.actor?.name ?? ''}</Text>
          <Text style={styles.brandTitle} numberOfLines={1}>
            {session.actor?.tenantName ?? ''}{session.actor?.role ? ` · ${session.actor.role}` : ''}
          </Text>
        </View>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Sign out"
          onPress={() => { void store.signOut().then(() => router.replace('/sign-in')); }}
          style={({ pressed }) => [styles.signOut, pressed && styles.rowPressed]}
        >
          <Ionicons name="log-out-outline" size={18} color={Colors.slate} />
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  sidebar: {
    width: 248,
    paddingTop: Spacing.md,
    backgroundColor: Colors.white,
    borderRightWidth: 1,
    borderRightColor: Colors.line,
  },
  scrollContent: { paddingHorizontal: Spacing.md, paddingBottom: Spacing.xl },
  logoRow: { flexDirection: 'row', alignItems: 'center', gap: Spacing.sm, paddingHorizontal: Spacing.sm, paddingBottom: Spacing.md },
  logoWord: { fontSize: FontSizes.lg, fontWeight: '800', color: Colors.navy },
  primaryGroup: { gap: 2 },
  section: { marginTop: Spacing.lg },
  sectionLabel: {
    fontSize: FontSizes.xs, fontWeight: '700', color: Colors.gray,
    textTransform: 'uppercase', letterSpacing: 0.8,
    paddingHorizontal: Spacing.sm, marginBottom: Spacing.xs,
  },
  row: {
    flexDirection: 'row', alignItems: 'center', gap: Spacing.sm,
    paddingHorizontal: Spacing.sm, paddingVertical: 9, borderRadius: Radius.md,
  },
  rowActive: { backgroundColor: Colors.accentLight },
  rowPressed: { backgroundColor: Colors.paper },
  rowLabel: { flex: 1, fontSize: FontSizes.base, fontWeight: '600', color: Colors.slate },
  rowLabelActive: { color: Colors.accent },
  brandRow: {
    flexDirection: 'row', alignItems: 'center', gap: Spacing.sm,
    paddingHorizontal: Spacing.md, paddingVertical: Spacing.md,
    borderTopWidth: 1, borderTopColor: Colors.line,
  },
  brandText: { flex: 1 },
  brandName: { fontSize: FontSizes.sm, fontWeight: '800', color: Colors.ink },
  brandTitle: { fontSize: FontSizes.xs, color: Colors.slate, marginTop: 1 },
  signOut: { padding: Spacing.sm, borderRadius: Radius.md },
});

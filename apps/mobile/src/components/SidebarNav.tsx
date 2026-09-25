// The desktop / wide-layout left navigation — ported from the prototype's
// SidebarNav (the design source of truth, docs/18-app-nav-parity.md). On
// phones the bottom tab bar is used unchanged; at >= 768px the root _layout
// renders this as a PERSISTENT rail beside the navigator, so pushed screens
// (Team, Reports, a job) never cover it. Primary destinations mirror the tab
// bar one-for-one; the tab bar's "More" is not repeated here — its contents
// are the Manage section (kept flat per docs/18 exception 3 -- production's
// Manage group stays, not the prototype's nested Insights/Settings menus).
import Ionicons from '@expo/vector-icons/Ionicons';
import { usePathname, useRouter } from 'expo-router';
import React from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';

import { LogoMark } from '@/components/LogoMark';
import type { Item } from '@/components/sidebar-nav-data';
import { MANAGE_EVERYONE, MANAGE_OWNER, MANAGE_STAFF, PRIMARY_STAFF, PRIMARY_TECH } from '@/components/sidebar-nav-data';
import { useSelect } from '@/lib/data';
import { useSession, useSessionStore } from '@/lib/session-context';
import { Colors, FontSizes, Radius, Spacing } from '@/lib/theme';

function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  if (parts.length === 1) return parts[0]!.slice(0, 2).toUpperCase();
  return (parts[0]![0]! + parts[parts.length - 1]![0]!).toUpperCase();
}

function NavRow({ item, active, badge, onPress }: { item: Item; active: boolean; badge?: number; onPress: () => void }) {
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="link"
      accessibilityLabel={item.label}
      style={({ pressed }) => [styles.row, active && styles.rowActive, pressed && !active && styles.rowPressed]}
    >
      <Ionicons name={item.icon} size={20} color={active ? Colors.navy : Colors.slate} />
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text style={[styles.rowLabel, active && styles.rowLabelActive]} numberOfLines={1}>{item.label}</Text>
        {item.sub ? <Text style={styles.rowSub} numberOfLines={1}>{item.sub}</Text> : null}
      </View>
      {badge && badge > 0 ? (
        <View style={styles.badge}>
          <Text style={styles.badgeText}>{badge}</Text>
        </View>
      ) : null}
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
  // Tech's "My hours" now lives in the primary list as Time (above), so the
  // Manage section is empty for them rather than showing it twice.
  const manage = isTech
    ? []
    : [...(isOwner ? MANAGE_OWNER : []), ...MANAGE_STAFF, ...MANAGE_EVERYONE];

  // Badge counts (Agent = pending drafts; Inbox = new leads + unread).
  // Cheap enough to run unconditionally: this rail mounts once and stays
  // mounted for the whole signed-in session.
  const newLeads = useSelect<{ id: string }>('lead', 'select=id&status=eq.new');
  const pendingAgent = useSelect<{ id: string }>('proposal', 'select=id&status=eq.pending');
  // Unread = the other side's rows: staff read 'in', a tech reads the office's 'out' on their own line.
  const unread = useSelect<{ id: string }>('message', isTech
    ? `select=id&direction=eq.out&read_at=is.null&tech_user_id=eq.${session.actor?.actorId ?? 'none'}`
    : 'select=id&direction=eq.in&read_at=is.null');

  const isActive = (path: string) => pathname === path || pathname.startsWith(`${path}/`);
  const badgeFor = (label: string) =>
    label === 'Inbox' ? newLeads.rows.length + unread.rows.length : label === 'Agent' ? pendingAgent.rows.length : undefined;

  async function signOut() {
    await store.signOut();
    router.replace('/sign-in');
  }

  return (
    <View style={styles.sidebar}>
      <ScrollView contentContainerStyle={styles.scrollContent} showsVerticalScrollIndicator={false}>
        <View style={styles.logoRow}>
          <LogoMark size={26} />
          <Text style={styles.logoWord}>Payrocket</Text>
        </View>

        <View style={styles.brandRow}>
          <View style={styles.avatar}>
            <Text style={styles.avatarText}>{initials(session.actor?.name ?? '?')}</Text>
          </View>
          <View style={styles.brandText}>
            <Text style={styles.brandName} numberOfLines={1}>{session.actor?.name ?? ''}</Text>
            <Text style={styles.brandTitle} numberOfLines={1}>
              {session.actor?.role ? `${session.actor.role[0]!.toUpperCase()}${session.actor.role.slice(1)}` : ''}
              {session.actor?.tenantName ? `, ${session.actor.tenantName}` : ''}
            </Text>
          </View>
        </View>

        {/* One clear destination for now (capturing a lead is the everyday
            "new work" entry point) rather than a full quick-create picker --
            the prototype's openQuickCreate menu has no production
            equivalent yet; upgrade this once one exists. */}
        {!isTech && (
          <Pressable
            style={({ pressed }) => [styles.newBtn, pressed && { opacity: 0.85 }]}
            onPress={() => router.push('/inbox')}
            accessibilityRole="button"
            accessibilityLabel="Capture a new lead"
          >
            <Ionicons name="add-circle" size={18} color={Colors.white} />
            <Text style={styles.newBtnText}>New</Text>
          </Pressable>
        )}

        <Pressable
          style={({ pressed }) => [styles.searchBtn, pressed && { opacity: 0.85 }]}
          onPress={() => router.push('/search' as never)}
          accessibilityRole="search"
          accessibilityLabel="Search (Command K)"
        >
          <Ionicons name="search" size={16} color={Colors.slate} />
          <Text style={styles.searchText}>Search</Text>
          <Text style={styles.searchKey}>⌘K</Text>
        </Pressable>

        <View style={styles.primaryGroup}>
          {primary.map((item) => (
            <NavRow key={item.path} item={item} active={isActive(item.path)} badge={badgeFor(item.label)} onPress={() => router.push(item.path as never)} />
          ))}
        </View>

        {manage.length > 0 && (
          <View style={styles.section}>
            <Text style={styles.sectionLabel}>Manage</Text>
            {manage.map((item) => (
              <NavRow key={item.path} item={item} active={isActive(item.path)} onPress={() => router.push(item.path as never)} />
            ))}
          </View>
        )}

        <View style={styles.logoutWrap}>
          <Pressable
            style={({ pressed }) => [styles.logoutRow, pressed && styles.rowPressed]}
            onPress={() => void signOut()}
            accessibilityRole="button"
            accessibilityLabel="Sign out"
          >
            <Ionicons name="log-out-outline" size={20} color={Colors.danger} />
            <Text style={styles.logoutLabel}>Sign out</Text>
          </Pressable>
        </View>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  searchBtn: {
    flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 8, marginBottom: 4, paddingHorizontal: 12,
    minHeight: 36, borderRadius: 8, borderWidth: 1, borderColor: Colors.line, backgroundColor: Colors.white,
  },
  searchText: { flex: 1, color: Colors.slate, fontSize: 14 },
  searchKey: { color: Colors.gray, fontSize: 12 },
  sidebar: {
    width: 248,
    paddingTop: Spacing.md,
    backgroundColor: Colors.white,
    borderRightWidth: 1,
    borderRightColor: Colors.line,
  },
  scrollContent: { paddingHorizontal: Spacing.md, paddingBottom: Spacing.xl },
  logoRow: { flexDirection: 'row', alignItems: 'center', gap: Spacing.sm, paddingHorizontal: Spacing.sm, paddingBottom: Spacing.md },
  logoWord: { fontSize: FontSizes.base, fontWeight: '800', color: Colors.navy },
  brandRow: {
    flexDirection: 'row', alignItems: 'center', gap: Spacing.md,
    paddingHorizontal: Spacing.sm, paddingBottom: Spacing.lg,
    borderTopWidth: 1, borderTopColor: Colors.line, paddingTop: Spacing.md,
  },
  avatar: {
    width: 40, height: 40, borderRadius: 20,
    backgroundColor: Colors.navy, alignItems: 'center', justifyContent: 'center',
  },
  avatarText: { fontSize: FontSizes.sm, fontWeight: '800', color: Colors.white },
  brandText: { flex: 1, minWidth: 0 },
  brandName: { fontSize: FontSizes.base, fontWeight: '800', color: Colors.ink },
  brandTitle: { fontSize: FontSizes.xs, color: Colors.slate, marginTop: 1 },
  newBtn: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6,
    backgroundColor: Colors.accent, borderRadius: Radius.md,
    paddingVertical: 10, marginHorizontal: Spacing.sm, marginBottom: Spacing.md,
  },
  newBtnText: { fontSize: FontSizes.base, fontWeight: '800', color: Colors.white },
  primaryGroup: { gap: 2 },
  section: { marginTop: Spacing.lg },
  sectionLabel: {
    fontSize: FontSizes.xs, fontWeight: '700', color: Colors.gray,
    textTransform: 'uppercase', letterSpacing: 0.6,
    paddingHorizontal: Spacing.sm, marginBottom: Spacing.xs,
  },
  row: {
    flexDirection: 'row', alignItems: 'center', gap: Spacing.md,
    paddingHorizontal: Spacing.sm, paddingVertical: 9, borderRadius: Radius.md,
  },
  rowActive: { backgroundColor: Colors.paper },
  rowPressed: { backgroundColor: Colors.paper },
  rowLabel: { fontSize: FontSizes.base, fontWeight: '600', color: Colors.slate },
  rowSub: { fontSize: 10, color: Colors.gray, marginTop: 1 },
  rowLabelActive: { color: Colors.navy, fontWeight: '700' },
  badge: {
    minWidth: 20, height: 20, paddingHorizontal: 6, borderRadius: Radius.pill,
    backgroundColor: Colors.accent, alignItems: 'center', justifyContent: 'center',
  },
  badgeText: { fontSize: FontSizes.xs, fontWeight: '800', color: Colors.white },
  logoutWrap: { marginTop: Spacing.xl, borderTopWidth: 1, borderTopColor: Colors.line, paddingTop: Spacing.md },
  logoutRow: {
    flexDirection: 'row', alignItems: 'center', gap: Spacing.md,
    paddingHorizontal: Spacing.sm, paddingVertical: 9, borderRadius: Radius.md,
  },
  logoutLabel: { fontSize: FontSizes.base, fontWeight: '700', color: Colors.danger },
});

/**
 * Desktop-width nav shell -- reported live 2026-09-22: on a full browser
 * window the app "shows as a mobile app" (bottom tab bar, no site nav) and
 * several sections (Reports, My hours, Team, Price book, Activity trail)
 * read as "missing" because they were only reachable by tapping into More.
 *
 * This is NOT a responsive redesign of every screen -- screen content still
 * renders at its mobile width/layout. It replaces the bottom tab bar with a
 * persistent left sidebar once the window is wide enough (see
 * WEB_SIDEBAR_BREAKPOINT in (tabs)/_layout.tsx), and surfaces the routes
 * that were previously nested under More directly as top-level links, so
 * nothing that exists in the app reads as absent on desktop.
 */
import Ionicons from '@expo/vector-icons/Ionicons';
import { usePathname, useRouter } from 'expo-router';
import React from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';

import { Colors, FontSizes, Radius, Spacing } from '@/lib/theme';

export const WEB_SIDEBAR_BREAKPOINT = 900;
export const WEB_SIDEBAR_WIDTH = 220;

type IconName = React.ComponentProps<typeof Ionicons>['name'];

interface NavItem {
  label: string;
  href: string;
  icon: IconName;
  hidden?: boolean;
}

interface Props {
  role: string | undefined;
  actorLabel?: string;
  onSignOut: () => void;
}

export function WebSidebarNav({ role, actorLabel, onSignOut }: Props) {
  const router = useRouter();
  const pathname = usePathname();
  const isTech = role === 'technician';
  const isStaff = role === 'owner' || role === 'dispatcher';

  const primary: NavItem[] = [
    { label: 'Home', href: '/(tabs)/home', icon: 'home' },
    { label: 'Leads', href: '/(tabs)/leads', icon: 'flash', hidden: isTech },
    { label: 'Agent', href: '/(tabs)/agent', icon: 'hardware-chip', hidden: isTech },
    { label: 'Jobs', href: '/(tabs)/jobs', icon: 'hammer' },
    { label: 'Customers', href: '/(tabs)/customers', icon: 'people', hidden: isTech },
    { label: 'Money', href: '/(tabs)/money', icon: 'cash', hidden: isTech },
  ];

  const more: NavItem[] = [
    { label: 'Reports', href: '/reports', icon: 'bar-chart', hidden: !isStaff },
    { label: 'My hours', href: '/timesheets', icon: 'time' },
    { label: 'Team & crews', href: '/team', icon: 'people-circle', hidden: !isStaff },
    { label: 'Price book', href: '/pricebook', icon: 'pricetag', hidden: !isStaff },
    { label: 'Activity trail', href: '/activity', icon: 'list', hidden: !isStaff },
    { label: 'Settings', href: '/(tabs)/more', icon: 'sparkles' },
  ];

  function isActive(href: string) {
    const clean = href.replace('(tabs)/', '');
    return pathname === clean || (clean !== '/' && pathname.startsWith(`${clean}/`));
  }

  function Item({ item }: { item: NavItem }) {
    if (item.hidden) return null;
    const active = isActive(item.href);
    return (
      <Pressable
        onPress={() => router.push(item.href as Parameters<typeof router.push>[0])}
        style={[styles.item, active && styles.itemActive]}
      >
        <Ionicons name={item.icon} size={18} color={active ? Colors.white : Colors.slate} style={styles.itemIcon} />
        <Text style={[styles.itemText, active && styles.itemTextActive]}>{item.label}</Text>
      </Pressable>
    );
  }

  return (
    <View style={styles.sidebar}>
      <Text style={styles.logo}>Payrocket</Text>
      <ScrollView contentContainerStyle={styles.scroll}>
        {primary.map((i) => <Item key={i.href} item={i} />)}
        <View style={styles.divider} />
        {more.map((i) => <Item key={i.href} item={i} />)}
      </ScrollView>
      <View style={styles.footer}>
        {actorLabel ? <Text style={styles.actor} numberOfLines={1}>{actorLabel}</Text> : null}
        <Pressable onPress={onSignOut} accessibilityRole="button">
          <Text style={styles.signOutText}>Sign out</Text>
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  // No explicit height here on purpose: this is a row-flex child with a
  // fixed width, so it stretches to the row's height by default. An
  // explicit height (even '100%') resolves against the nearest ancestor
  // with an explicit height on web -- inside a flex:1 chain that's usually
  // nothing, which silently collapses the sidebar to zero height.
  sidebar: {
    width: WEB_SIDEBAR_WIDTH,
    backgroundColor: Colors.navy,
    paddingTop: Spacing.xl,
    paddingHorizontal: Spacing.md,
    alignSelf: 'stretch',
  },
  logo: { color: Colors.white, fontWeight: '900', fontSize: FontSizes.lg, marginBottom: Spacing.lg, paddingHorizontal: Spacing.sm },
  scroll: { paddingBottom: Spacing.lg },
  item: { flexDirection: 'row', alignItems: 'center', paddingVertical: 10, paddingHorizontal: Spacing.sm, borderRadius: Radius.md, marginBottom: 2 },
  itemIcon: { marginRight: Spacing.sm },
  itemActive: { backgroundColor: Colors.accent },
  itemText: { color: Colors.slate, fontSize: FontSizes.sm, fontWeight: '600' },
  itemTextActive: { color: Colors.white },
  divider: { height: 1, backgroundColor: Colors.navyLight, marginVertical: Spacing.md },
  footer: { paddingVertical: Spacing.md, borderTopWidth: 1, borderTopColor: Colors.navyLight },
  actor: { color: Colors.slate, fontSize: FontSizes.xs, marginBottom: Spacing.sm, paddingHorizontal: Spacing.sm },
  signOutText: { color: Colors.gray, fontSize: FontSizes.xs, fontWeight: '700', paddingHorizontal: Spacing.sm, paddingVertical: 6 },
});

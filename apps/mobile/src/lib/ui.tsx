/** The app's small UI kit — same visual system as the prototype. Dark-mode aware (S24, docs/19): every color reference resolves live via useThemeColors/useThemedStyles instead of a module-level StyleSheet, so these components follow the system scheme automatically. See lib/theme.ts's header comment for the conversion pattern this file follows. */
import React from 'react';
import { ActivityIndicator, Pressable, Text, View } from 'react-native';
import type { StyleProp, ViewStyle } from 'react-native';

import { FontSizes, Radius, Spacing, useThemeColors, useThemedStyles } from './theme';
import type { ColorTokens } from './theme';

export function Card({ children, style }: { children: React.ReactNode; style?: StyleProp<ViewStyle> }) {
  const styles = useThemedStyles(makeStyles);
  return <View style={[styles.card, style]}>{children}</View>;
}

export function SectionLabel({ children }: { children: React.ReactNode }) {
  const styles = useThemedStyles(makeStyles);
  return <Text style={styles.sectionLabel} accessibilityRole="header">{children}</Text>;
}

export function Button({
  label, onPress, variant = 'primary', disabled,
}: {
  label: string; onPress: () => void; variant?: 'primary' | 'secondary' | 'ghost' | 'danger'; disabled?: boolean;
}) {
  const Colors = useThemeColors();
  const styles = useThemedStyles(makeStyles);
  const bg = variant === 'primary' ? Colors.accent : variant === 'danger' ? Colors.danger : variant === 'secondary' ? Colors.navy : 'transparent';
  const fg = variant === 'ghost' ? Colors.slate : Colors.white;
  return (
    <Pressable
      style={[styles.button, { backgroundColor: bg }, variant === 'ghost' && styles.ghost, disabled && { opacity: 0.5 }]}
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={label}
    >
      <Text style={[styles.buttonText, { color: fg }]}>{label}</Text>
    </Pressable>
  );
}

// Raw enum values ("sent", "changes_requested", "void") never reach a person as-is (docs/17 P2).
const STATUS_WORDS: Record<string, string> = {
  void: 'Cancelled', changes_requested: 'Changes requested', en_route: 'On the way', in_progress: 'In progress',
  unscheduled: 'Not scheduled', draft: 'Draft', sent: 'Sent', paid: 'Paid', overdue: 'Overdue', approved: 'Approved',
  declined: 'Declined', expired: 'Expired', scheduled: 'Scheduled', completed: 'Done', invoiced: 'Invoiced',
  new: 'New', contacted: 'Contacted', quoted: 'Quoted', won: 'Won', lost: 'Lost', pending: 'Waiting',
};
export function statusLabel(label: string): string {
  if (STATUS_WORDS[label]) return STATUS_WORDS[label];
  return /^[a-z_]+$/.test(label) ? label.charAt(0).toUpperCase() + label.slice(1).replace(/_/g, ' ') : label;
}

export function Badge({ label, tone = 'info' }: { label: string; tone?: 'info' | 'success' | 'warning' | 'danger' }) {
  const Colors = useThemeColors();
  const styles = useThemedStyles(makeStyles);
  const map = {
    info: { bg: Colors.infoBg, fg: Colors.info },
    success: { bg: Colors.successBg, fg: Colors.success },
    warning: { bg: Colors.warningBg, fg: Colors.warning },
    danger: { bg: Colors.dangerBg, fg: Colors.danger },
  }[tone];
  return (
    <View style={[styles.badge, { backgroundColor: map.bg }]}>
      <Text style={[styles.badgeText, { color: map.fg }]}>{statusLabel(label)}</Text>
    </View>
  );
}

export function Loading({ label }: { label?: string }) {
  const Colors = useThemeColors();
  const styles = useThemedStyles(makeStyles);
  return (
    <View style={styles.loading}>
      <ActivityIndicator color={Colors.navy} />
      {label ? <Text style={styles.loadingText}>{label}</Text> : null}
    </View>
  );
}

export function ErrorNote({ message, onRetry }: { message: string; onRetry?: () => void }) {
  const Colors = useThemeColors();
  const styles = useThemedStyles(makeStyles);
  return (
    <Card style={{ backgroundColor: Colors.dangerBg }}>
      <Text style={styles.errorText}>{message}</Text>
      {onRetry ? <Button label="Retry" variant="ghost" onPress={onRetry} /> : null}
    </Card>
  );
}

export function Empty({ message }: { message: string }) {
  const styles = useThemedStyles(makeStyles);
  return (
    <Card>
      <Text style={styles.emptyText}>{message}</Text>
    </Card>
  );
}

function makeStyles(Colors: ColorTokens) {
  return {
    card: { backgroundColor: Colors.white, borderRadius: Radius.lg, padding: Spacing.lg, marginBottom: Spacing.md },
    sectionLabel: { fontSize: FontSizes.xs, fontWeight: '800' as const, color: Colors.slate, letterSpacing: 0.6, textTransform: 'uppercase' as const, marginBottom: Spacing.sm, marginTop: Spacing.md },
    button: { borderRadius: Radius.md, paddingVertical: Spacing.sm + 2, paddingHorizontal: Spacing.lg, alignItems: 'center' as const, justifyContent: 'center' as const, minHeight: 44, marginTop: Spacing.xs },
    ghost: { borderWidth: 1, borderColor: Colors.line },
    buttonText: { fontWeight: '800' as const, fontSize: FontSizes.sm },
    badge: { borderRadius: Radius.pill, paddingHorizontal: 8, paddingVertical: 3, alignSelf: 'flex-start' as const },
    badgeText: { fontSize: 12, fontWeight: '800' as const },
    loading: { padding: Spacing.xl, alignItems: 'center' as const, gap: Spacing.sm },
    loadingText: { color: Colors.slate, fontSize: FontSizes.sm },
    errorText: { color: Colors.danger, fontSize: FontSizes.sm, marginBottom: Spacing.xs },
    emptyText: { color: Colors.slate, fontSize: FontSizes.sm, textAlign: 'center' as const, paddingVertical: Spacing.sm },
  };
}

/** The app's small UI kit — same visual system as the prototype. */
import React from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import type { StyleProp, ViewStyle } from 'react-native';

import { Colors, FontSizes, Radius, Spacing } from './theme';

export function Card({ children, style }: { children: React.ReactNode; style?: StyleProp<ViewStyle> }) {
  return <View style={[styles.card, style]}>{children}</View>;
}

export function SectionLabel({ children }: { children: React.ReactNode }) {
  return <Text style={styles.sectionLabel} accessibilityRole="header">{children}</Text>;
}

export function Button({
  label, onPress, variant = 'primary', disabled,
}: {
  label: string; onPress: () => void; variant?: 'primary' | 'secondary' | 'ghost' | 'danger'; disabled?: boolean;
}) {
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
  return (
    <View style={styles.loading}>
      <ActivityIndicator color={Colors.navy} />
      {label ? <Text style={styles.loadingText}>{label}</Text> : null}
    </View>
  );
}

export function ErrorNote({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <Card style={{ backgroundColor: Colors.dangerBg }}>
      <Text style={styles.errorText}>{message}</Text>
      {onRetry ? <Button label="Retry" variant="ghost" onPress={onRetry} /> : null}
    </Card>
  );
}

export function Empty({ message }: { message: string }) {
  return (
    <Card>
      <Text style={styles.emptyText}>{message}</Text>
    </Card>
  );
}

const styles = StyleSheet.create({
  card: { backgroundColor: Colors.white, borderRadius: Radius.lg, padding: Spacing.lg, marginBottom: Spacing.md },
  sectionLabel: { fontSize: FontSizes.xs, fontWeight: '800', color: Colors.slate, letterSpacing: 0.6, textTransform: 'uppercase', marginBottom: Spacing.sm, marginTop: Spacing.md },
  button: { borderRadius: Radius.md, paddingVertical: Spacing.sm + 2, paddingHorizontal: Spacing.lg, alignItems: 'center', justifyContent: 'center', minHeight: 44, marginTop: Spacing.xs },
  ghost: { borderWidth: 1, borderColor: Colors.line },
  buttonText: { fontWeight: '800', fontSize: FontSizes.sm },
  badge: { borderRadius: Radius.pill, paddingHorizontal: 8, paddingVertical: 3, alignSelf: 'flex-start' },
  badgeText: { fontSize: 12, fontWeight: '800' },
  loading: { padding: Spacing.xl, alignItems: 'center', gap: Spacing.sm },
  loadingText: { color: Colors.slate, fontSize: FontSizes.sm },
  errorText: { color: Colors.danger, fontSize: FontSizes.sm, marginBottom: Spacing.xs },
  emptyText: { color: Colors.slate, fontSize: FontSizes.sm, textAlign: 'center', paddingVertical: Spacing.sm },
});

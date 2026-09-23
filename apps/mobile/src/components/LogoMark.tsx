// The Payrocket mark: a navy tile with a rocket glyph -- ported from the
// prototype's src/components/Logo.tsx (design source of truth, docs/18's
// visual-parity table). Ionicons glyph, not an image asset, so it renders
// identically on iOS/Android/web with no new dependency. One shared
// component so the mark can't fork again across sign-in, the sidebar, and
// (later) payrocket-admin.
import Ionicons from '@expo/vector-icons/Ionicons';
import React from 'react';
import { StyleSheet, View } from 'react-native';

import { Colors } from '@/lib/theme';

export function LogoMark({ size = 56 }: { size?: number }) {
  const r = size * 0.28;
  return (
    <View style={[styles.mark, { width: size, height: size, borderRadius: r }]}>
      <Ionicons name="rocket" size={size * 0.52} color={Colors.white} />
    </View>
  );
}

const styles = StyleSheet.create({
  mark: { backgroundColor: Colors.navy, alignItems: 'center', justifyContent: 'center', overflow: 'hidden' },
});

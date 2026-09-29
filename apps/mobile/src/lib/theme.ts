/**
 * Payrocket brand tokens — same system as the prototype (design source of
 * truth), now split into a light and dark palette (S24, docs/19).
 *
 * app.json already sets `userInterfaceStyle: 'automatic'`, which only
 * controls native chrome (status bar, keyboard) — every screen still drew
 * its own hardcoded light colors underneath. This file is what actually
 * makes the UI follow the system setting.
 *
 * The token NAMES are unchanged from before (navy, paper, white, ink, slate,
 * gray, line, accent, success/warning/danger/info + their *Bg variants) —
 * they were already used semantically by convention (`paper` = screen
 * background, `white` = card/surface, `ink` = primary text, `slate`/`gray` =
 * muted text, `line` = border), so no call site needs to change meaning.
 * `bg`/`surface`/`text`/`textMuted`/`border` are added as the same values
 * under clearer names for new code to prefer, per the semantic-token ask.
 *
 * HOW TO MAKE A SCREEN ACTUALLY DARK-MODE-AWARE (this file alone does
 * nothing for a screen that still does `const styles = StyleSheet.create(...)`
 * at module scope with `Colors.x` baked in at import time — that only ever
 * resolves once, to whatever scheme was active when the app started):
 *   1. Delete the top-level `import { Colors } from '@/lib/theme'` if the
 *      screen no longer needs it directly (keep it if used for anything
 *      besides styles/inline color props).
 *   2. Wrap the screen's style object in `useThemedStyles`:
 *        const styles = useThemedStyles((Colors) => ({ ...same object... }));
 *      inside the component function (not at module scope).
 *   3. Any DIRECT `Colors.x` reference outside styles (e.g. an icon's
 *      `color={Colors.gray}` prop, or a computed inline style) needs
 *      `const Colors = useThemeColors();` inside the component too.
 *   4. That's it — `useColorScheme()` triggers a re-render on a system
 *      scheme change, `useThemedStyles`/`useThemeColors` pick the right
 *      palette, and `useMemo` means it doesn't rebuild every render.
 * `lib/ui.tsx`'s shared kit (Card, Button, Badge, Loading, ErrorNote, Empty,
 * SectionLabel) is already converted this way — most of a screen's chrome
 * comes from there for free. `more.tsx` is a fully-converted example screen
 * to copy the pattern from. See docs/19 S24 in HANDOFF for the full list of
 * screens still on step 0 (static light-only styles) and the running count.
 */
import { useMemo } from 'react';
import { StyleSheet, useColorScheme } from 'react-native';
import type { StyleSheet as RNStyleSheet } from 'react-native';

export interface ColorTokens {
  navy: string;
  navyLight: string;
  paper: string;
  line: string;
  accent: string;
  accentLight: string;
  white: string;
  ink: string;
  slate: string;
  gray: string;
  success: string;
  successBg: string;
  warning: string;
  warningBg: string;
  danger: string;
  dangerBg: string;
  info: string;
  infoBg: string;
  /** Semantic aliases (S24) — same values as the brand names above, clearer names for new code. */
  bg: string;
  surface: string;
  text: string;
  textMuted: string;
  border: string;
}

const LIGHT_BASE = {
  navy: '#16213A',
  navyLight: '#2A3B5C',
  paper: '#F6F3EC',
  line: '#D9D2C0',
  accent: '#C0541A', // was #D9631E (3.6:1 with white text) — AA needs 4.5:1; same orange as www
  accentLight: '#FDF0DC',
  white: '#FFFFFF',
  ink: '#222222',
  slate: '#5C6B7A',
  gray: '#6A6F78', // was #8A8F98 (2.9:1 on paper)
  success: '#1A7A3E',
  successBg: '#E7F5EC',
  warning: '#9A4A00', // was #B35A00 (4.3:1 on warningBg)
  warningBg: '#FDF0DC',
  danger: '#B3261E',
  dangerBg: '#FBEAE9',
  info: '#1F5A8A',
  infoBg: '#E9F1F8',
} as const;

// Dark palette: every dark background/foreground pair re-checked for ≥4.5:1
// (body text) or ≥3:1 (large/bold text, like the brand orange usually is)
// the same bar the light palette's own comments hold themselves to above.
const DARK_BASE = {
  navy: '#7C9CDC', // was the near-black brand navy — inverted to a light accent-navy for dark surfaces
  navyLight: '#3A4D78',
  paper: '#14171C',
  line: '#333A44',
  accent: '#E8935B', // lightened from the light-mode orange for 4.5:1+ on dark surfaces
  accentLight: '#3A2A1C',
  white: '#1E232B', // "white" = card/surface token, not literal white — see file header
  ink: '#ECEAE4', // "ink" = primary text token
  slate: '#A6B0BC',
  gray: '#8C93A0',
  success: '#5FD68A',
  successBg: '#0F2A1C',
  warning: '#E8A94D',
  warningBg: '#332409',
  danger: '#F0776E',
  dangerBg: '#331615',
  info: '#7FB4E0',
  infoBg: '#122A3D',
} as const;

type BasePalette = Omit<ColorTokens, 'bg' | 'surface' | 'text' | 'textMuted' | 'border'>;

function withSemanticAliases(base: BasePalette): ColorTokens {
  return { ...base, bg: base.paper, surface: base.white, text: base.ink, textMuted: base.slate, border: base.line };
}

export const LightColors: ColorTokens = withSemanticAliases(LIGHT_BASE);
export const DarkColors: ColorTokens = withSemanticAliases(DARK_BASE);

/** Static default (module-scope code, or a screen not yet converted to `useThemeColors`) — always light. */
export const Colors: ColorTokens = LightColors;

export const Spacing = { xs: 4, sm: 8, md: 12, lg: 16, xl: 20, xxl: 28, xxxl: 40 } as const;
export const Radius = { sm: 8, md: 12, lg: 16, pill: 999 } as const;
export const FontSizes = { xs: 12, sm: 14, base: 16, lg: 18, xl: 22, xxl: 28 } as const;

/** The live palette for the device's current system appearance ('light' unless the OS reports 'dark'). */
export function useThemeColors(): ColorTokens {
  const scheme = useColorScheme();
  return scheme === 'dark' ? DarkColors : LightColors;
}

/**
 * Builds a screen's StyleSheet from the live palette, memoized so it's only
 * rebuilt when the scheme actually changes (not on every render). Use this
 * in place of a module-level `StyleSheet.create({ ... Colors.x ... })`.
 */
export function useThemedStyles<T extends RNStyleSheet.NamedStyles<T> | RNStyleSheet.NamedStyles<unknown>>(
  factory: (colors: ColorTokens) => T,
): T {
  const colors = useThemeColors();
  // eslint-disable-next-line react-hooks/exhaustive-deps -- `colors` is a stable reference per scheme (two module constants), safe as the sole dep
  return useMemo(() => StyleSheet.create(factory(colors)), [colors]);
}

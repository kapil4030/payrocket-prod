/** Payrocket brand tokens — same system as the prototype (design source of truth). */
export const Colors = {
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

export const Spacing = { xs: 4, sm: 8, md: 12, lg: 16, xl: 20, xxl: 28, xxxl: 40 } as const;
export const Radius = { sm: 8, md: 12, lg: 16, pill: 999 } as const;
export const FontSizes = { xs: 12, sm: 14, base: 16, lg: 18, xl: 22, xxl: 28 } as const;

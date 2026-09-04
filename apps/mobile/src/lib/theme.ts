/** Payrocket brand tokens — same system as the prototype (design source of truth). */
export const Colors = {
  navy: '#16213A',
  navyLight: '#2A3B5C',
  paper: '#F6F3EC',
  line: '#D9D2C0',
  accent: '#D9631E',
  accentLight: '#FDF0DC',
  white: '#FFFFFF',
  ink: '#222222',
  slate: '#5C6B7A',
  gray: '#8A8F98',
  success: '#1A7A3E',
  successBg: '#E7F5EC',
  warning: '#B35A00',
  warningBg: '#FDF0DC',
  danger: '#B3261E',
  dangerBg: '#FBEAE9',
  info: '#1F5A8A',
  infoBg: '#E9F1F8',
} as const;

export const Spacing = { xs: 4, sm: 8, md: 12, lg: 16, xl: 20, xxl: 28, xxxl: 40 } as const;
export const Radius = { sm: 8, md: 12, lg: 16, pill: 999 } as const;
export const FontSizes = { xs: 12, sm: 14, base: 16, lg: 18, xl: 22, xxl: 28 } as const;

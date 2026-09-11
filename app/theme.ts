import { Platform } from 'react-native';

// Studio chrome is distinct from the yellow skeleton pixels rendered by the
// analysis workers. Keep telestrator stable so annotations retain their meaning.
export const colors = {
  court: '#F3F6FA',
  panel: '#FFFFFF',
  line: '#DDE4EE',
  chalk: '#162B49',
  slate: '#5D6E84',
  accent: '#245BDB',
  accentSoft: '#EAF0FF',
  ink: '#12243E',
  onInk: '#FFFFFF',
  mutedOnInk: '#BDCADB',
  telestrator: '#FFD447',
  flag: '#B53D37',
  flagSoft: '#FFF0EE',
  flagMinor: '#B3730A',
  flagMinorSoft: '#FFF6E6',
  improved: '#197052',
  improvedSoft: '#EAF6EF',
  scrim: 'rgba(12, 26, 46, 0.78)',
} as const;

export const spacing = { xs: 4, sm: 8, md: 12, lg: 16, xl: 24, xxl: 32, xxxl: 48 } as const;
export const radii = { card: 24, button: 14, chip: 999, still: 16 } as const;
export const layout = {
  screenGutter: 24,
  cardPadding: 24,
  buttonHeight: 52,
  minTouchTarget: 44,
  maxWidth: 1160,
  wideBreakpoint: 800,
} as const;

// Rounded system typography is available offline and in the existing native
// binary; no font download or native rebuild can hold up the camera screen.
const fontFamily = Platform.select({ ios: 'System', android: 'sans-serif', default: 'Avenir Next, Avenir, system-ui, sans-serif' });
export const type = {
  display: { fontFamily, fontSize: 40, lineHeight: 46, fontWeight: '700' as const, letterSpacing: -1.5, color: colors.chalk },
  headline: { fontFamily, fontSize: 22, lineHeight: 29, fontWeight: '700' as const, letterSpacing: -0.5, color: colors.chalk },
  body: { fontFamily, fontSize: 16, lineHeight: 25, fontWeight: '400' as const, color: colors.chalk },
  label: { fontFamily, fontSize: 13, lineHeight: 19, fontWeight: '600' as const, color: colors.slate },
  data: { fontFamily, fontSize: 14, lineHeight: 21, fontWeight: '500' as const, fontVariant: ['tabular-nums' as const], color: colors.chalk },
};

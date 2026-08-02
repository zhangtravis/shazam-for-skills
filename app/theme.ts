import { Platform } from 'react-native';

// Design tokens - "The Film Room" (shazam-planning/docs/ui-design.md).
// Define once, import everywhere; no inline hex, no magic numbers in
// screens/components. Ported near-verbatim from the archived hackathon
// app's theme.ts - this file was already clean and matched the design doc
// exactly, nothing here needed rebuilding.

export const colors = {
  court: '#10141A', // app background - blue-tinted charcoal, not pure black
  panel: '#1B222C', // cards, sheets, tab bar
  line: '#2A3340', // hairline borders, dividers
  chalk: '#F2F4F6', // primary text
  slate: '#8B95A5', // secondary text, labels
  telestrator: '#FFD447', // THE accent: skeleton overlay, record ring, active states, links
  flag: '#FF6B4A', // flaws, deltas needing fixing, errors
  improved: '#3DDC97', // positive deltas, progress, "improved since last session"
  scrim: 'rgba(16, 20, 26, 0.72)', // semi-opaque `court` - text-on-image legibility
} as const;

// Rules: telestrator = attention, flag = problems, improved = wins - never
// decorative. One accent per component; a card showing a flaw uses `flag`,
// not both.

export const spacing = {
  xs: 4,
  sm: 8,
  md: 12,
  lg: 16,
  xl: 24,
  xxl: 32,
} as const;

export const radii = {
  card: 14,
  button: 12,
  chip: 999,
  still: 10,
} as const;

export const layout = {
  screenGutter: spacing.lg,
  cardPadding: spacing.lg,
  buttonHeight: 52,
  minTouchTarget: 44,
} as const;

// Type: system SF Pro (default RN font) + SpaceMono for anything measured
// or timestamped - the uppercase label + mono data pairing is the
// film-room look. Numbers never render in the default face.
export const type = {
  display: { fontSize: 28, fontWeight: '800' as const, letterSpacing: -0.3 },
  headline: { fontSize: 20, fontWeight: '700' as const },
  body: { fontSize: 16, lineHeight: 24, fontWeight: '400' as const },
  label: {
    fontSize: 12,
    fontWeight: '600' as const,
    textTransform: 'uppercase' as const,
    letterSpacing: 0.96, // ~0.08em at 12px
    color: colors.slate,
  },
  // No SpaceMono asset bundled yet - falls back to platform monospace.
  data: { fontSize: 15, fontFamily: Platform.select({ ios: 'Menlo', android: 'monospace', default: 'monospace' }), fontWeight: '400' as const },
} as const;

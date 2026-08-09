import { Platform } from 'react-native';

// Design tokens - originally "The Film Room" (shazam-planning/docs/ui-design.md,
// a dark theme). Pivoted to light on direct user feedback during phone
// testing - token NAMES kept stable (every screen/component already
// imports them by name, never inline hex) even though a couple no longer
// literally describe their value (`chalk` is now dark text, not light) -
// renaming would touch every file that imports them for zero behavior
// change. `shazam-planning/docs/ui-design.md` is intentionally NOT updated -
// it's the other repo's historical planning record, not this repo's live
// source of truth (that's SESSION-NOTES.md/STATE.md here).
// Define once, import everywhere; no inline hex, no magic numbers in
// screens/components.

export const colors = {
  court: '#F5F6F8', // app background - soft off-white, not stark white
  panel: '#FFFFFF', // cards, sheets, tab bar
  line: '#E2E5EA', // hairline borders, dividers
  chalk: '#14181F', // primary text - near-black, faint blue tint (keeps the old palette's coolness)
  slate: '#5B6472', // secondary text, labels
  // Unchanged from the dark theme on purpose: this exact yellow is burned
  // into the server-rendered skeleton overlay stills too (renderKeyFrameStills)
  // - changing it here would desync the UI accent from the actual annotated
  // video pixels shown in the same screen.
  telestrator: '#FFD447', // THE accent: skeleton overlay, record ring, active states, links
  flag: '#D6402A', // flaws, deltas needing fixing, errors - deepened from the dark-theme value, which is too low-contrast as text on a light panel
  improved: '#1E9E74', // positive deltas, progress, "improved since last session" - deepened, same reason
  // Unchanged: composites over photographic video stills for tag legibility
  // (YOU/COACH labels), not app chrome - stays dark regardless of app theme.
  scrim: 'rgba(16, 20, 26, 0.72)', // semi-opaque - text-on-image legibility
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

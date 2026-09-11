import type { Severity } from './api';
import { colors } from '../theme';

// Re-exported so callers (SeverityChip) can import both the function and its
// argument type from this one file rather than reaching into `./api`
// separately for the type.
export type { Severity };

/** One place deciding what a severity looks like ON THE CHIP (and its
 * caption) shown in the coaching card - NOT the two callout rings, which
 * decide their own colours elsewhere and deliberately do not call this:
 *   - the burned-in attempt-still ring is `OVERLAY_STYLE` (pipeline/src/overlay.ts),
 *     read via `app/lib/renderCallout.ts` - it is baked into the video frame,
 *     stroked over dark footage.
 *   - the reference-still ring is always `colors.accent` (app/theme.ts, drawn
 *     in `app/components/PhaseBlock.tsx`) and is never severity-coloured -
 *     it marks a location, not a verdict.
 * The two ring palettes differ deliberately: `OVERLAY_STYLE` is tuned to
 * read over dark video, `theme.ts` sits on a light card. A future third
 * severity level needs this function AND both of those edited by hand - they
 * will not drift into sync on their own. */
export function severityStyle(severity: Severity): { label: string; color: string; background: string } {
  switch (severity) {
    case 'good':
      return { label: 'On reference', color: colors.improved, background: colors.improvedSoft };
    case 'minor':
      return { label: 'Slightly off', color: colors.flagMinor, background: colors.flagMinorSoft };
    case 'major':
      return { label: 'Needs work', color: colors.flag, background: colors.flagSoft };
  }
}

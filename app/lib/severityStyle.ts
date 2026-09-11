import type { Severity } from './api';
import { colors } from '../theme';

// Re-exported so callers (SeverityChip) can import both the function and its
// argument type from this one file rather than reaching into `./api`
// separately for the type.
export type { Severity };

/** One place deciding what a severity looks like, so the chip, the caption
 * and the callout ring cannot drift apart on the same phase. */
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

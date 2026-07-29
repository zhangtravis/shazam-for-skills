import type { FrameLandmarks, Side } from './types';
import * as L from './landmarks';

export interface ShootingSideResult {
  side: Side;
  rightVisibility: number;
  leftVisibility: number;
}

/**
 * Auto-selects the shooting arm by average wrist visibility across the clip.
 *
 * Reliable for side-view clips (the shooting-side wrist is consistently far
 * more visible). NOT reliable for back-view clips - margins can come out
 * within one or two percentage points of each other (effectively a coin
 * flip), and checking visibility specifically at the release frame doesn't
 * fix this either. Treat back-view side selection as an open problem (a
 * dedicated ball-position signal, an explicit hint, or accepting reduced
 * confidence in arm-specific metrics for that angle group) rather than
 * trusting this heuristic there. See docs/PIPELINE.md §4.
 */
export function pickShootingSide(frames: FrameLandmarks[]): ShootingSideResult {
  const detected = frames.filter((f) => f.detected && f.image);
  const rightVisibility = detected.reduce((sum, f) => sum + f.image![L.RIGHT_WRIST][3], 0) / detected.length;
  const leftVisibility = detected.reduce((sum, f) => sum + f.image![L.LEFT_WRIST][3], 0) / detected.length;
  return {
    side: rightVisibility >= leftVisibility ? 'right' : 'left',
    rightVisibility,
    leftVisibility,
  };
}

import type { FrameLandmarks, Side } from './types';
import type { LateralityConfig, LateralityMargin, LateralitySignal, LimbSet, PositionLandmark } from './laterality';
import { resolveLaterality } from './laterality';
import { mirrorFrames } from './mirror';

/** Every declared `LateralitySignal`, scored in this fixed order everywhere
 * a report is printed or asserted against, so output is stable to read and
 * diff. See GitHub issue #37. */
export const ALL_SIGNALS: LateralitySignal[] = ['peak_height', 'excursion', 'angular_velocity'];

/**
 * Below this margin, a validating clip's pick is treated as noise rather
 * than evidence, even if it happens to land on the correct side - a margin
 * this close to zero doesn't discriminate the two candidates in any
 * meaningful sense. Deliberately much looser than `laterality.ts`'s
 * `CONFIDENCE_MARGIN_RATIO` (1%, the RUNTIME bar for trusting a single
 * live clip's pick) - these answer different questions. A signal can be
 * correctly, validly the right choice for a skill (this floor) while still
 * legitimately abstaining on a specific hard clip at runtime (that bar).
 * Basketball's own recommended signal (`excursion`) proves this isn't
 * hypothetical: it's correct on `real-clip-free-throw-back` with a margin
 * of ~0.49%, comfortably above this floor but below the runtime one - see
 * docs/PIPELINE.md §4.2. Setting THIS floor as high as the runtime bar
 * would mean basketball could never validate any signal at all, since that
 * thinness is a property of the motion (both hands travel together until
 * release), not of any particular signal's quality.
 */
export const MIN_VALIDATION_MARGIN_RATIO = 0.001;

export interface GroundTruthClip {
  /** Human-readable, e.g. a fixture filename - used only in reports/errors. */
  label: string;
  frames: FrameLandmarks[];
  /** The side this clip is known, independently of any signal, to favor -
   * established by rendering + eyeballing the original clip (see
   * docs/PIPELINE.md §4.2's original occlusion-bug writeup for an example
   * of that process) or, for a mirrored clip, by construction (see
   * `mirror.ts`). */
  knownSide: Side;
}

/** Doubles a set of ground-truth clips with their mirror images - see
 * `mirror.ts`. A mirrored clip's `knownSide` is the flip of the original's,
 * established by construction rather than by separately labelling it.
 * Doubling this way is how a small number of real, hand-verified clips
 * becomes real per-side coverage without hand-labelling a second set - the
 * "reusable mirror helper" issue #37 asks for, applied. */
export function withMirrors(clips: GroundTruthClip[]): GroundTruthClip[] {
  return clips.flatMap((clip) => [
    clip,
    {
      label: `${clip.label} (mirrored)`,
      frames: mirrorFrames(clip.frames),
      knownSide: clip.knownSide === 'right' ? 'left' : 'right',
    },
  ]);
}

export interface SignalMiss {
  clipLabel: string;
  expectedSide: Side;
  gotSide: Side;
  margin: LateralityMargin;
}

export interface SignalReport {
  signal: LateralitySignal;
  correctCount: number;
  totalCount: number;
  /** Smallest margin among clips this signal got RIGHT. Only meaningful
   * when `correctCount === totalCount` - see `MIN_VALIDATION_MARGIN_RATIO`.
   * `Infinity` if every clip's margin was itself `Infinity` (every clip had
   * one fully-occluded side - see `laterality.ts`'s `marginRatio`), 0 if no
   * clip was scored correctly at all. */
  worstMarginRatio: number;
  misses: SignalMiss[];
}

/**
 * Scores every `LateralitySignal` against a set of known-handedness clips -
 * the "signal-scoring harness" from GitHub issue #37: this is what turns
 * "which signal should this skill declare?" from a guess into a
 * measurement. Pass `withMirrors(baseClips)` to include the free per-clip
 * mirror coverage; pass `baseClips` alone to score only real, unmirrored
 * evidence.
 */
export function scoreSkillSignals(
  clips: GroundTruthClip[],
  config: { limbSet: LimbSet; landmark: PositionLandmark },
  signals: LateralitySignal[] = ALL_SIGNALS,
): Record<LateralitySignal, SignalReport> {
  const result = {} as Record<LateralitySignal, SignalReport>;
  for (const signal of signals) {
    const fullConfig: LateralityConfig = { model: 'dominant_limb', limbSet: config.limbSet, signal, landmark: config.landmark };
    let correctCount = 0;
    let worstMarginRatio = Infinity;
    const misses: SignalMiss[] = [];
    for (const clip of clips) {
      const resolved = resolveLaterality(clip.frames, fullConfig);
      if (resolved.side === clip.knownSide) {
        correctCount++;
        // Only a both-limbs clip contributes a ratio. A single-limb clip is
        // maximally confident and has no ratio to fold in - skipping it
        // preserves the old behaviour, where its `Infinity` was a no-op for
        // Math.min - and a no-evidence clip could never be scored correct.
        if (resolved.basis === 'both_limbs') worstMarginRatio = Math.min(worstMarginRatio, resolved.marginRatio);
      } else {
        misses.push({ clipLabel: clip.label, expectedSide: clip.knownSide, gotSide: resolved.side, margin: resolved.basis === 'both_limbs' ? { basis: 'both_limbs', marginRatio: resolved.marginRatio } : { basis: resolved.basis } });
      }
    }
    result[signal] = { signal, correctCount, totalCount: clips.length, worstMarginRatio: correctCount === 0 ? 0 : worstMarginRatio, misses };
  }
  return result;
}

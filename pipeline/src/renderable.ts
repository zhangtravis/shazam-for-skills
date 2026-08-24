import type { FrameLandmarks, FrameFeatures, Side, Phases } from './types';
import type { SkillDefinition } from './skill';
import { canonicalizeFrames } from './canonicalize';
import { resolveLaterality, type LateralityConfig, type LateralityMargin } from './laterality';
import { extractFeatureSeries } from './features';
import { detectPhases } from './keyEvents';
import { longestLateralitySegment } from './validity';

/**
 * Infers fps from consecutive frames' own `timestampMs` (always present
 * regardless of `detected`, since it's assigned at decode time before pose
 * detection ever runs) - median of 1000/delta across the whole series, for
 * robustness against any single glitchy gap. This is what lets a renderer
 * work identically across every write path (`pose_extractions.landmarks`
 * from any source) without depending on fps being separately stored
 * anywhere: it's always recoverable from the landmarks array alone, the one
 * piece of data every write path unconditionally produces the same way.
 */
export function inferFpsFromFrames(frames: FrameLandmarks[]): number {
  if (frames.length < 2) throw new Error('inferFpsFromFrames: need at least 2 frames');
  const deltas: number[] = [];
  for (let i = 1; i < frames.length; i++) {
    const delta = frames[i].timestampMs - frames[i - 1].timestampMs;
    if (delta > 0) deltas.push(delta);
  }
  if (deltas.length === 0) throw new Error('inferFpsFromFrames: no positive timestamp deltas found');
  deltas.sort((a, b) => a - b);
  const medianDeltaMs = deltas[Math.floor(deltas.length / 2)];
  return 1000 / medianDeltaMs;
}

export interface RenderableClip {
  side: Side;
  fps: number;
  phases: Phases;
  features: (FrameFeatures | null)[];
  canonicalYawDegrees: number;
  /** False when `resolveLaterality` couldn't confidently tell the two
   * candidate sides apart (see laterality.ts's `CONFIDENCE_MARGIN_RATIO`).
   * `side`/`features`/`phases` are still computed and returned - this is a
   * curated reference clip, not a live attempt, so there is no validity
   * gate to hard-fail here - but a caller aggregating multiple clips into a
   * tolerance band MUST check this and exclude an unconfident clip rather
   * than silently pooling a possibly-wrong-arm clip in. See
   * docs/PIPELINE.md §4.2 and `extractReferencePoses.ts`. */
  lateralityConfident: boolean;
  /** Carries its own `basis` discriminant - narrow on it before reading a
   * ratio. See `LateralityMargin` in laterality.ts. */
  lateralityMargin: LateralityMargin;
}

/**
 * The single reconciliation point for rendering: given ONLY a raw
 * `FrameLandmarks[]` (what every pipeline write path stores, regardless of
 * which script or runtime produced it - reference clip or user attempt) and
 * the skill's declared laterality config, derives everything a renderer
 * needs via the same shared, tested functions every other pipeline stage
 * uses. Two different rows processed through this function cannot disagree
 * about what "side" or "phases" means, because it's the same code computing
 * both - this is what makes reference and user output genuinely comparable,
 * independent of whatever each write path did or didn't additionally
 * persist. See docs/ARCHITECTURE.md "Reconciled pipeline output".
 *
 * Stage order matches `docs/design/README.md`'s MoCap diagram: canonicalize
 * (world landmarks only) → resolve laterality → extract features → detect
 * phases. Canonicalization is re-derived here rather than stored
 * pre-applied, for the same reason phases and features already are: two
 * rows can't disagree about the result if it's the same code computing it
 * fresh every time, and `landmarks` stays the raw, unmodified extraction
 * output.
 *
 * `skill` is optional and additive (Task 7, #11 R6): omitted, `features`/
 * `phases` fall through to `extractFeatureSeries`/`detectPhases`'s own
 * protected-test-only default (unchanged behaviour - this is what
 * `analyzeAttempt.ts`/`analyzeReferenceClip.ts` and the two protected
 * regression tests still rely on; widening THEIR signatures is separate,
 * out-of-scope work, see metrics.ts's doc comment). Passed, it flows to
 * both - a caller MUST pass the same skill to whatever it does with
 * `features`/`phases` afterward (e.g. `computePhaseMetrics`), since a real
 * skill's `frameSignals[].name` (e.g. "wristY") differs from the default's
 * (e.g. "wristYImage") - mixing a skill-driven `computePhaseMetrics` call
 * with default-driven `features` would silently look up the wrong key.
 */
export function deriveRenderableClip(
  frames: FrameLandmarks[],
  lateralityConfig: LateralityConfig,
  skill?: Pick<SkillDefinition, 'frameSignals' | 'phases'>,
): RenderableClip {
  const fps = inferFpsFromFrames(frames);
  const { frames: canonicalFrames, yawDegrees } = canonicalizeFrames(frames);
  // Resolved from the trimmed segment, not the full clip - see
  // `longestLateralitySegment`'s doc comment (validity.ts) and
  // ondevice-parity-findings.md's "Case 1". features/phases below still use
  // the full `canonicalFrames` - only the side decision is scoped down.
  const laterality = resolveLaterality(longestLateralitySegment(canonicalFrames), lateralityConfig);
  const features = extractFeatureSeries(canonicalFrames, laterality.side, skill);
  const phases = detectPhases(features, fps, skill);
  return {
    side: laterality.side,
    fps,
    phases,
    features,
    canonicalYawDegrees: yawDegrees,
    lateralityConfident: laterality.confident,
    lateralityMargin: laterality.basis === 'both_limbs'
      ? { basis: 'both_limbs', marginRatio: laterality.marginRatio }
      : { basis: laterality.basis },
  };
}

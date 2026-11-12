import type { ObjectTracks } from './tracks';
import type { FrameLandmarks, FrameFeatures, Side, Phases } from './types';
import { dropPoseGlitches } from './poseGlitches';
import type { SkillDefinition } from './skill';
import { canonicalizeFrames } from './canonicalize';
import { resolveLaterality, marginOf, type LateralityConfig, type LateralityMargin } from './laterality';
import { extractFeatureSeries } from './features';
import { detectPhases } from './keyEvents';
import { lateralitySegmentFor } from './validity';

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

/**
 * The instant to seek to for a given frame of a landmark series - the frame's
 * OWN recorded timestamp, nudged half a frame later.
 *
 * Seeking to `frameIndex / fps` instead is wrong in two ways that both showed
 * up on a real attempt (2026-09-15, a golf swing whose stills sat ~2 frames
 * ahead of their skeletons - legs lined up, arms did not):
 *
 * - Every extractor writes `timestampMs` as a whole number, so a 30fps clip
 *   is 0, 33, 67, 100... and `inferFpsFromFrames` reads the median delta of
 *   33 as **30.303fps**. Multiplying a frame index by that 1% error puts
 *   frame 190 two frames early. The frame's own timestamp carries no such
 *   accumulating error, whatever fps the clip really runs at (a
 *   variable-frame-rate phone recording included, where no single fps is
 *   right for every frame).
 * - A frame is DISPLAYED over the window that starts at its timestamp, so
 *   seeking to exactly that value sits on the boundary, where whole-
 *   millisecond rounding can land inside the PREVIOUS frame. Half a frame
 *   later is inside the intended window by construction, and never reaches
 *   the next one.
 *
 * Both the app (AVAssetImageGenerator, zero tolerance) and the reference
 * still renderer (ffmpeg -ss) go through this, so a skeleton drawn from
 * frame N is always drawn on the image of frame N.
 */
export function stillSeekMs(frames: Pick<FrameLandmarks, 'timestampMs'>[], frameIndex: number): number {
  const frame = frames[frameIndex];
  if (!frame) {
    throw new Error(`stillSeekMs: frame ${frameIndex} is outside a ${frames.length}-frame series`);
  }
  return frame.timestampMs + halfFrameMs(frames);
}

function halfFrameMs(frames: Pick<FrameLandmarks, 'timestampMs'>[]): number {
  const deltas: number[] = [];
  for (let i = 1; i < frames.length; i++) {
    const delta = frames[i]!.timestampMs - frames[i - 1]!.timestampMs;
    if (delta > 0) deltas.push(delta);
  }
  if (deltas.length === 0) return 0;
  deltas.sort((a, b) => a - b);
  return deltas[Math.floor(deltas.length / 2)]! / 2;
}

/**
 * Frames to ask "what movement is this?" with, before any skill has been
 * chosen for the clip - evenly spaced across the frames where a person was
 * actually detected, in time order.
 *
 * Deliberately plain. This is the sampling that was measured: with frames at
 * even fractions of the clip, one Claude call named the sport correctly on
 * 60 of 60 labelled clips (coach/src/classify.ts). Sampling around the
 * fastest hand motion instead sounds better and is not - a free throw's
 * fastest wrist frame is the hand dropping after the release, and a clip
 * that opens with dribbling has its longest fast stretch there - and when
 * the frames were re-sampled that way for the one thing the model does get
 * wrong (which tennis stroke), accuracy fell rather than rose.
 *
 * Undetected frames are skipped: a clip often opens before the athlete walks
 * into shot, and an empty frame is a wasted question.
 */
export function classificationFrames(frames: FrameLandmarks[], count = 4): number[] {
  const detected = frames.map((f, i) => (f.detected && f.image ? i : -1)).filter((i) => i >= 0);
  if (detected.length === 0) return [];
  const picked = Array.from({ length: count }, (_, i) =>
    detected[Math.min(detected.length - 1, Math.floor(((i + 1) / (count + 1)) * detected.length))]!);
  return [...new Set(picked)];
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
  options?: { objects?: ObjectTracks },
): RenderableClip {
  const fps = inferFpsFromFrames(frames);
  // One-frame MediaPipe glitches are dropped before anything reads the pose
  // (poseGlitches.ts) - the same call analyzeAttempt makes, so a reference
  // clip and an attempt are cleaned identically.
  const { frames: canonicalFrames, yawDegrees } = canonicalizeFrames(dropPoseGlitches(frames));
  // Resolved from the trimmed segment, not the full clip - see
  // `longestLateralitySegment`'s doc comment (validity.ts) and
  // ondevice-parity-findings.md's "Case 1". features/phases below still use
  // the full `canonicalFrames` - only the side decision is scoped down.
  const laterality = resolveLaterality(lateralitySegmentFor(canonicalFrames, lateralityConfig), lateralityConfig);
  const features = extractFeatureSeries(canonicalFrames, laterality.side, skill);
  const phases = detectPhases(features, fps, skill, options);
  return {
    side: laterality.side,
    fps,
    phases,
    features,
    canonicalYawDegrees: yawDegrees,
    lateralityConfident: laterality.confident,
    lateralityMargin: marginOf(laterality),
  };
}

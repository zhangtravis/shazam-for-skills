import type { FrameLandmarks, FrameFeatures, Side, Phases } from './types';
import { canonicalizeFrames } from './canonicalize';
import { resolveLaterality, type LateralityConfig } from './laterality';
import { extractFeatureSeries } from './features';
import { detectPhases } from './keyEvents';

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
 */
export function deriveRenderableClip(frames: FrameLandmarks[], lateralityConfig: LateralityConfig): RenderableClip {
  const fps = inferFpsFromFrames(frames);
  const { frames: canonicalFrames, yawDegrees } = canonicalizeFrames(frames);
  const { side } = resolveLaterality(canonicalFrames, lateralityConfig);
  const features = extractFeatureSeries(canonicalFrames, side);
  const phases = detectPhases(features, fps);
  return { side, fps, phases, features, canonicalYawDegrees: yawDegrees };
}

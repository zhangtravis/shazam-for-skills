import type { FrameLandmarks, FrameFeatures, Side, Phases } from './types';
import { pickShootingSide } from './shootingSide';
import { extractFeatureSeries } from './features';
import { detectPhases } from './keyEvents';

/**
 * Infers fps from consecutive frames' own `timestampMs` (always present
 * regardless of `detected`, since it's assigned at decode time before pose
 * detection ever runs) - median of 1000/delta across the whole series, for
 * robustness against any single glitchy gap. This is what lets a renderer
 * work identically across every write path (reference_poses.landmarks,
 * attempt_results.landmarks from any of the three attempt-persistence
 * scripts) without depending on fps being separately stored anywhere: it's
 * always recoverable from the landmarks array alone, the one piece of data
 * every write path unconditionally produces the same way.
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
}

/**
 * The single reconciliation point for rendering: given ONLY a raw
 * `FrameLandmarks[]` (what every pipeline write path stores, regardless of
 * which script or runtime produced it - reference clip or user attempt),
 * derives everything a renderer needs via the same shared, tested functions
 * every other pipeline stage already uses. Two different rows processed
 * through this function cannot disagree about what "side" or "phases"
 * means, because it's the same code computing both - this is what makes
 * reference and user output genuinely comparable, independent of whatever
 * each write path did or didn't additionally persist. See
 * docs/ARCHITECTURE.md "Reconciled pipeline output".
 */
export function deriveRenderableClip(frames: FrameLandmarks[]): RenderableClip {
  const fps = inferFpsFromFrames(frames);
  const { side } = pickShootingSide(frames);
  const features = extractFeatureSeries(frames, side);
  const phases = detectPhases(features, fps);
  return { side, fps, phases, features };
}

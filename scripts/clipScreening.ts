// Pure helpers shared by the Phase 1 clip-screening tools (probeMovement.ts,
// overlayFrames.ts, cutSegment.ts) - see .claude/skills/adding-a-movement.
// Kept separate from those CLIs so the arithmetic that decides "is this clip
// usable" is testable without a video file, an ffmpeg binary or a canvas.
import type { FrameLandmarks } from 'pipeline';

const LEFT_HIP = 23;
const RIGHT_HIP = 24;

/** Image-space hip centre, or null for an undetected frame. Image
 * coordinates are normalized to frame size, so every distance below is a
 * fraction of frame width/height and comparable across resolutions. */
export function hipCenter(frame: FrameLandmarks): [number, number] | null {
  if (!frame.detected || !frame.image) return null;
  const left = frame.image[LEFT_HIP];
  const right = frame.image[RIGHT_HIP];
  if (!left || !right) return null;
  return [(left[0] + right[0]) / 2, (left[1] + right[1]) / 2];
}

export interface ContinuityReport {
  /** Typical frame-to-frame hip movement. A useful scale for reading the rest. */
  medianStep: number;
  /** Frames whose hip moved further than `teleportThreshold` in one step. */
  teleports: { frame: number; dist: number }[];
  /** The five largest single-frame steps, worst first. */
  worst: { frame: number; dist: number }[];
  /** How far the hip centre ranged across the clip, as a fraction of frame width. */
  travelX: number;
  xRange: [number, number] | null;
}

/**
 * Two different questions about one clip, both answered from the hip centre.
 *
 * **Did the tracked body jump to a different person?** MediaPipe Pose returns
 * exactly one person and does not track identity across frames, so in footage
 * with a second body the extraction can silently become an extraction of
 * someone else - with confident landmarks throughout (docs/PIPELINE.md 4.2).
 *
 * **A LOUD switch shows up here as a teleport. A SLOW one does not.** Measured
 * on a real two-person clip (Dd81zHyH8QU, 2026-09-06): the tracked body moved
 * between two people across roughly twenty frames at ~0.036 of frame width per
 * frame - under any per-frame threshold loose enough to avoid firing on a real
 * jump. This function therefore CANNOT prove the right person was tracked. Only
 * looking at overlaid frames can (scripts/overlayFrames.ts).
 *
 * **Does the athlete stay put?** `travelX` answers that, and it decides whether
 * image-x displacement metrics mean anything: a golf swing or a free throw
 * stays within a few percent of frame width, while a volleyball approach
 * crosses 0.35-0.75 of it, which makes raw image-x differences a measure of
 * where he ran, not of how he moved.
 */
export function continuityReport(
  frames: FrameLandmarks[],
  { teleportThreshold = 0.05, frameOffset = 0 }: { teleportThreshold?: number; frameOffset?: number } = {},
): ContinuityReport {
  const steps: { frame: number; dist: number }[] = [];
  for (let i = 1; i < frames.length; i++) {
    const previous = hipCenter(frames[i - 1]!);
    const current = hipCenter(frames[i]!);
    if (!previous || !current) continue;
    steps.push({ frame: i + frameOffset, dist: Math.hypot(current[0] - previous[0], current[1] - previous[1]) });
  }
  const byDistance = [...steps].sort((a, b) => a.dist - b.dist);
  const xs = frames.map(hipCenter).filter((p): p is [number, number] => p !== null).map((p) => p[0]);
  return {
    medianStep: byDistance.length ? byDistance[Math.floor(byDistance.length / 2)]!.dist : 0,
    teleports: steps.filter((s) => s.dist > teleportThreshold),
    worst: [...byDistance].reverse().slice(0, 5),
    travelX: xs.length ? Math.max(...xs) - Math.min(...xs) : 0,
    xRange: xs.length ? [Math.min(...xs), Math.max(...xs)] : null,
  };
}

export interface CropSpec { width: number; height: number; x: number; y: number }

/** ffmpeg's `crop=W:H:X:Y`, in pixels, origin top-left. Rejected rather than
 * passed through, because ffmpeg's own error for a malformed filter arrives
 * after the encode has already started. */
export function parseCropSpec(spec: string): CropSpec {
  const match = /^(\d+):(\d+):(\d+):(\d+)$/.exec(spec);
  if (!match) throw new Error(`--crop must be W:H:X:Y in whole pixels, got "${spec}"`);
  const [width, height, x, y] = match.slice(1).map(Number) as [number, number, number, number];
  if (width === 0 || height === 0) throw new Error(`--crop width and height must be non-zero, got "${spec}"`);
  return { width, height, x, y };
}

/** Seconds between two cut points. A repetition longer than `maxSeconds`
 * is reported as a warning rather than an error: it is usually two reps in
 * one range, which `Phases` cannot represent (one frame per phase, ADR 0016
 * limit 3), but a genuinely slow movement is not this function's call. */
export function segmentDuration(start: number, end: number, maxSeconds = 15): { seconds: number; warning: string | null } {
  if (!Number.isFinite(start) || !Number.isFinite(end)) throw new Error(`--start and --end must be numbers, got ${start} and ${end}`);
  const seconds = end - start;
  if (!(seconds > 0)) throw new Error(`--end (${end}) must be after --start (${start})`);
  return {
    seconds,
    warning: seconds > maxSeconds ? `${seconds.toFixed(1)}s is long for one repetition - check it holds exactly one.` : null,
  };
}

/** Frame index -> seconds, for pulling that frame back out of the video.
 * Takes the clip's REAL frame rate: the Mac harness once hardcoded 24fps and
 * mislabelled every 30fps clip (SESSION-NOTES 2026-08-26). */
export function frameToSeconds(frame: number, fps: number): number {
  if (!(fps > 0)) throw new Error(`fps must be positive, got ${fps}`);
  if (!Number.isInteger(frame) || frame < 0) throw new Error(`frame must be a non-negative integer, got ${frame}`);
  return frame / fps;
}

/** ffprobe prints `r_frame_rate` as a rational ("30000/1001"). */
export function parseFrameRate(rFrameRate: string): number {
  const [num, den] = rFrameRate.trim().split('/').map(Number);
  if (!num || !Number.isFinite(num)) throw new Error(`unparseable r_frame_rate "${rFrameRate}"`);
  const fps = num / (den && Number.isFinite(den) ? den : 1);
  if (!(fps > 0)) throw new Error(`unparseable r_frame_rate "${rFrameRate}"`);
  return fps;
}


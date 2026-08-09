import type { FrameFeatures, Phases } from './types';

/**
 * Width of the moving average applied before any reversal search, in frames
 * (~0.38s at the ~24fps these clips run at).
 *
 * Sized from the two timescales it has to separate, NOT tuned to taste:
 *   - pose-estimation jitter is 1-2 deg of knee angle over 1-3 frames;
 *   - a real phase transition is 10-40 deg over 10-20 frames.
 * A window between those survives the second and erases the first.
 *
 * 5 was too narrow and caused #41: on real-clip-free-throw-right2 the shooter
 * holds a stance for ~20 frames, so kneeAngle is a flat noisy plateau, and a
 * 1.0 deg jitter at frame 25 survived smoothing as a "local max". The backward
 * walk committed to it immediately and setup collapsed onto dip, reading
 * elbowAngle at 158.6 deg instead of ~118 deg.
 *
 * Crucially, no *magnitude* threshold can fix that case: the CORRECT setup on
 * free-throw-right is itself only a 1.6 deg bump on its plateau, while the
 * WRONG one on right2 is a 1.0 deg bump. The two are not separable by
 * prominence - only by smoothing the plateau flat first.
 *
 * Measured elbowAngle SD across the three side-view fixtures, by window:
 * 5 -> 33.1 (broken), 7 -> 11.0, 9 -> 11.2, 11 -> 12.1, 15 -> 31.4 (the real
 * motion is smoothed away too). 9 is chosen over 7's marginally lower SD
 * because it sits mid-plateau rather than one step from the cliff at 5.
 */
const SMOOTHING_WINDOW = 9;

/** Light moving average - removes single-frame jitter without erasing the
 * real multi-frame shape of the motion. */
function smooth(values: Map<number, number>, idxs: number[], window = SMOOTHING_WINDOW): Map<number, number> {
  const out = new Map<number, number>();
  const n = idxs.length;
  const half = Math.floor(window / 2);
  for (let pos = 0; pos < n; pos++) {
    const lo = Math.max(0, pos - half);
    const hi = Math.min(n, pos + half + 1);
    let sum = 0;
    for (let k = lo; k < hi; k++) sum += values.get(idxs[k])!;
    out.set(idxs[pos], sum / (hi - lo));
  }
  return out;
}

/**
 * Walk backward from startFrame; stop at the FIRST frame where the smoothed
 * value stops increasing further back - i.e. the nearest local max. Never
 * re-extends past a confirmed reversal, even if a more extreme value exists
 * further back.
 *
 * This is the validated fix for two approaches that look reasonable and are
 * both wrong (see docs/PIPELINE.md §6.1-6.2):
 *   - "argmax over a fixed window before the next known event" latches onto
 *     an unrelated dribble bounce if one falls inside the window.
 *   - "walk backward tracking a running best, break once prominence exceeded"
 *     can re-extend past a small dip onto an even more extreme, unrelated
 *     peak further back, because the check only ever triggers a break, never
 *     commits to a peak once descent has begun.
 * Smoothing + strict first-reversal stop avoids both failure modes.
 *
 * Smoothing is deliberately computed only over frames up to and including
 * startFrame, not the full series (regression: real-clip-free-throw-woman-right,
 * where startFrame = release lands exactly on a sharp V-shaped minimum in raw
 * wristY). A centered window evaluated AT that minimum blends in the post-release
 * rebound frames just after it, which can make smoothed(release) come out HIGHER
 * (less extreme) than smoothed(release - 1) even though raw release is the true
 * minimum. That inversion fails the walk's very first comparison and collapses
 * dip onto release before a single backward step is taken. Clipping the window
 * at startFrame is exactly how `smooth` already treats the true start/end of the
 * whole series - startFrame is the right edge of what this particular search is
 * allowed to see.
 */
function nearestLocalMaxBackward(values: Map<number, number>, idxs: number[], startFrame: number): number {
  const pos = idxs.indexOf(startFrame);
  const searchIdxs = idxs.slice(0, pos + 1);
  const smoothed = smooth(values, searchIdxs);
  let bestIdx = startFrame;
  for (let j = searchIdxs.length - 2; j >= 0; j--) {
    const i = searchIdxs[j];
    const iNext = searchIdxs[j + 1];
    if (smoothed.get(i)! >= smoothed.get(iNext)!) {
      bestIdx = i;
    } else {
      break;
    }
  }
  return bestIdx;
}

/**
 * Detects setup/dip/release/followThrough frame indices.
 *
 * `release` is the single GLOBAL extremum of wrist height across the entire
 * clip (highest physical wrist point = smallest image-space y) - reliable
 * even when the clip contains an earlier, lower-magnitude false peak (a
 * pump-fake, an early partial raise, a dribble): the true release
 * consistently reaches a higher point than any such false peak.
 *
 * `dip` and `setup` walk backward from a known point using
 * nearestLocalMaxBackward - dip from release (on wrist height), setup from
 * dip (on knee angle, i.e. straightest legs = the stable stance right
 * before dipping).
 *
 * `followThrough` is NOT independently detected - it's release + a small
 * fixed time offset (~0.3s), capped at the last available frame.
 *
 * Expect setup <= dip < release < followThrough always. setup and dip CAN
 * coincide - some shooters have no distinct static dip, dribbling straight
 * into the shot (see docs/PIPELINE.md §6.4). Do not tune
 * this further to force a hip-height dip where the real motion has none;
 * that's a product-level open question, not a detector bug.
 *
 * The one caveat, learned from #41: setup === dip is ALSO what a backward walk
 * that stalled on plateau jitter looks like. Before accepting a collapse as
 * real, check whether the signal between the two anchors actually lacks a
 * turnaround - and whether the metric read there is in family with the other
 * clips. #41's was 158.6 deg against 97.5 and 99.7, which is what gave it away.
 */
export function detectPhases(features: (FrameFeatures | null)[], fps: number): Phases {
  const idxs: number[] = [];
  features.forEach((f, i) => {
    if (f) idxs.push(i);
  });
  if (idxs.length === 0) {
    throw new Error('detectPhases: no detected frames in series');
  }

  const wristY = new Map<number, number>();
  const knee = new Map<number, number>();
  for (const i of idxs) {
    wristY.set(i, features[i]!.wristYImage);
    knee.set(i, features[i]!.kneeAngle);
  }

  let releaseFrame = idxs[0];
  for (const i of idxs) {
    if (wristY.get(i)! < wristY.get(releaseFrame)!) releaseFrame = i;
  }

  const dipFrame = nearestLocalMaxBackward(wristY, idxs, releaseFrame);
  const setupFrame = nearestLocalMaxBackward(knee, idxs, dipFrame);

  const lastIdx = idxs[idxs.length - 1];
  const followThroughFrame = Math.min(releaseFrame + Math.round(0.3 * fps), lastIdx);

  return { setup: setupFrame, dip: dipFrame, release: releaseFrame, followThrough: followThroughFrame };
}

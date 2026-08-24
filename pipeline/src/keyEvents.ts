import type { FrameFeatures, Phases } from './types';
import type { PhaseDecl } from './skill';
import { resolveStrategy } from './strategies';

/**
 * Basketball's `phases[]` in RESOLUTION order - a hand transcription of
 * content/skills/basketball-free-throw.json's `phases` block.
 *
 * It is a second source of truth, on purpose and only until Task 5:
 * `pipeline/` may not read the filesystem (CLAUDE.md), so `detectPhases`
 * cannot load the skill file until it takes a `skill` argument.
 *
 * Exported ONLY so test/strategies.test.ts can assert this array is deeply
 * equal to the JSON's `phases[]`. That is a structural check on purpose:
 * comparing detected frames instead would miss a drift that happens to round
 * to the same index (`seconds: 0.31` vs `0.3` at 24fps is the same frame).
 * Task 5 deletes this array, and that assertion is its deletion proof.
 */
export const PHASE_DECLS: PhaseDecl[] = [
  { name: 'release', strategy: 'global_extremum', params: { signal: 'wristY', extremum: 'min' } },
  { name: 'dip', strategy: 'nearest_local_extremum_back', params: { signal: 'wristY', from: 'release', extremum: 'max' } },
  { name: 'setup', strategy: 'nearest_local_extremum_back', params: { signal: 'kneeAngle', from: 'dip', extremum: 'max' } },
  { name: 'followThrough', strategy: 'fixed_offset_after', params: { from: 'release', seconds: 0.3 } },
];

/** Declared frame-signal name -> the FrameFeatures field it names today. Same
 * transcription caveat as PHASE_DECLS: Task 5 replaces this with
 * `FrameFeatures.values[name]`, computed from `skill.frameSignals` through
 * MEASUREMENTS. */
const SIGNAL_FIELD: Record<string, (f: FrameFeatures) => number> = {
  wristY: (f) => f.wristYImage,
  kneeAngle: (f) => f.kneeAngle,
};

/** Values of one declared frame signal over the detected frames. A phase that
 * declares no signal (followThrough is located from time alone) gets an empty
 * map, which its strategy never reads. */
function signalValues(
  features: (FrameFeatures | null)[],
  idxs: number[],
  signal: string | number | undefined,
): Map<number, number> {
  const out = new Map<number, number>();
  if (signal === undefined) return out;
  const read = SIGNAL_FIELD[String(signal)];
  if (!read) {
    throw new Error(
      `detectPhases: a phase declares frame signal "${signal}", which is not computed here ` +
        `(pipeline/src/keyEvents.ts). Available: ${Object.keys(SIGNAL_FIELD).join(', ')}`,
    );
  }
  for (const i of idxs) out.set(i, read(features[i]!));
  return out;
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
 *
 * The locating logic itself now lives in strategies.ts, moved there unchanged;
 * this function is the driver that feeds each declaration its signal and the
 * phases already located.
 */
export function detectPhases(features: (FrameFeatures | null)[], fps: number): Phases {
  const idxs: number[] = [];
  features.forEach((f, i) => {
    if (f) idxs.push(i);
  });
  if (idxs.length === 0) {
    throw new Error('detectPhases: no detected frames in series');
  }

  const resolved: Record<string, number> = {};
  for (const decl of PHASE_DECLS) {
    const params = decl.params ?? {};
    const signalMap = signalValues(features, idxs, params.signal);
    resolved[decl.name] = resolveStrategy(decl.strategy)({
      features,
      idxs,
      signalMap,
      signalOf: (i) => signalMap.get(i)!,
      fps,
      params,
      resolved,
    });
  }

  return {
    setup: resolved.setup!,
    dip: resolved.dip!,
    release: resolved.release!,
    followThrough: resolved.followThrough!,
  };
}

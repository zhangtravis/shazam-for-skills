import type { FrameFeatures, Phases } from './types';
import type { SkillDefinition, PhaseDecl } from './skill';
import { resolveStrategy } from './strategies';

/**
 * Pre-Task-5 default, kept ONLY as `detectPhases`'s fallback for callers
 * that don't pass a skill: `renderable.ts`'s `deriveRenderableClip` (which
 * every one of `analyzeAttempt`/`analyzeReferenceClip` still calls without
 * one), and two pre-refactor regression tests -
 * `pipeline/test/keyEvents.test.ts` and
 * `pipeline/test/keyEventsSmoothingBoundary.test.ts` - which predate the
 * skill parameter and are deliberately NOT edited by this task (their
 * numeric pins are the byte-identity proof). Those two tests build
 * `FrameFeatures` objects directly, bypassing `extractFeatureSeries`
 * entirely, so their objects have no `values` bag - see `signalValue`
 * below, whose flat-object fallback is what makes that still work. Every
 * signal name here is chosen to equal the pre-refactor flat field name
 * (`wristYImage`, not the real skill file's `wristY`) for exactly that
 * reason.
 *
 * NOT exported, NOT the primary path, and NOT the same thing PHASE_DECLS
 * was: PHASE_DECLS drove every call before this task (there was no
 * alternative) and was verified byte-identical to the skill file's
 * `phases[]` by strategies.test.ts. This is a narrower, one-directional
 * compatibility shim for callers that predate the skill parameter; a caller
 * that passes a real skill (golden.test.ts, and eventually every runtime
 * path) bypasses it entirely, and nothing checks it against the skill file
 * because it isn't meant to match one - it only has to keep reproducing
 * basketball's own numbers, which the two pinned regression tests already
 * verify directly.
 */
const LEGACY_DEFAULT_PHASES: PhaseDecl[] = [
  { name: 'release', strategy: 'global_extremum', params: { signal: 'wristYImage', extremum: 'min' } },
  { name: 'dip', strategy: 'nearest_local_extremum_back', params: { signal: 'wristYImage', from: 'release', extremum: 'max' } },
  { name: 'setup', strategy: 'nearest_local_extremum_back', params: { signal: 'kneeAngle', from: 'dip', extremum: 'max' } },
  { name: 'followThrough', strategy: 'fixed_offset_after', params: { from: 'release', seconds: 0.3 } },
];

/** Reads one declared frame signal's value off a frame. Frames produced by
 * `extractFeatureSeries` always carry every signal under `values`; the two
 * pre-Task-5 tests named above construct raw `FrameFeatures`-shaped objects
 * directly and have no `values` bag, so this falls back to reading the flat
 * field of the same name off the frame itself - see `LEGACY_DEFAULT_PHASES`
 * above for why that fallback's signal names were chosen to match. */
function signalValue(f: FrameFeatures, name: string): number {
  const v = f.values ? f.values[name] : (f as unknown as Record<string, number>)[name];
  if (v === undefined) {
    throw new Error(
      `detectPhases: frame signal "${name}" was not found on this frame's features - declared in a ` +
        'phase but never computed (check the skill\'s frameSignals[], or extractFeatureSeries was ' +
        'called with a different skill than detectPhases).',
    );
  }
  return v;
}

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
  const name = String(signal);
  for (const i of idxs) out.set(i, signalValue(features[i]!, name));
  return out;
}

/**
 * Detects phase frame indices, walking `skill.phases` in RESOLUTION order
 * (later phases may reference earlier ones via `params.from`).
 *
 * For basketball: `release` is the single GLOBAL extremum of wrist height
 * across the entire clip (highest physical wrist point = smallest image-space
 * y) - reliable even when the clip contains an earlier, lower-magnitude false
 * peak (a pump-fake, an early partial raise, a dribble): the true release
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
 * The locating logic itself lives in strategies.ts; this function is the
 * driver that feeds each declaration its signal and the phases already
 * located.
 */
export function detectPhases(
  features: (FrameFeatures | null)[],
  fps: number,
  skill: Pick<SkillDefinition, 'phases'> = { phases: LEGACY_DEFAULT_PHASES },
): Phases {
  const idxs: number[] = [];
  features.forEach((f, i) => {
    if (f) idxs.push(i);
  });
  if (idxs.length === 0) {
    throw new Error('detectPhases: no detected frames in series');
  }

  const resolved: Record<string, number> = {};
  for (const decl of skill.phases) {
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

  return resolved;
}

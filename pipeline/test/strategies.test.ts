import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { STRATEGIES, resolveStrategy } from '../src/strategies';
import { PHASE_DECLS, detectPhases } from '../src/keyEvents';
import { extractFeatureSeries } from '../src/features';
import { resolveLaterality } from '../src/laterality';
import type { SkillDefinition } from '../src/skill';
import type { FrameFeatures, FrameLandmarks } from '../src/types';
import {
  BASKETBALL_LATERALITY_CONFIG, REAL_CLIP_FRAMES, REAL_CLIP_FPS, REAL_CLIP_SIDE,
} from './fixtures';
import realWomanRight from './fixtures/real-clip-free-throw-woman-right.json';

const skill = JSON.parse(fs.readFileSync(
  path.join(
    path.dirname(new URL(import.meta.url).pathname),
    '..', '..', 'content', 'skills', 'basketball-free-throw.json',
  ),
  'utf8',
)) as SkillDefinition;

/**
 * Declared frame-signal name -> the FrameFeatures field it names today.
 * Deliberately re-derived here rather than imported from keyEvents.ts: this
 * test's whole job is to drive the strategies from the skill FILE, along a
 * path independent of detectPhases's own wiring, and compare the results.
 * Task 5 deletes both copies when FrameFeatures becomes `values[name]`.
 */
const SIGNAL_FIELD: Record<string, (f: FrameFeatures) => number> = {
  wristY: (f) => f.wristYImage,
  kneeAngle: (f) => f.kneeAngle,
};

/** A minimal driver over `skill.phases`, in declared (resolution) order -
 * the same walk Task 5 moves into detectPhases itself. */
function locatePhasesFromDeclaration(
  phases: SkillDefinition['phases'],
  features: (FrameFeatures | null)[],
  fps: number,
): Record<string, number> {
  const idxs: number[] = [];
  features.forEach((f, i) => {
    if (f) idxs.push(i);
  });
  const resolved: Record<string, number> = {};
  for (const decl of phases) {
    const params = decl.params ?? {};
    const signalMap = new Map<number, number>();
    if (typeof params.signal === 'string') {
      const read = SIGNAL_FIELD[params.signal]!;
      for (const i of idxs) signalMap.set(i, read(features[i]!));
    }
    resolved[decl.name] = resolveStrategy(decl.strategy)({
      features, idxs, signalMap, signalOf: (i) => signalMap.get(i)!, fps, params, resolved,
    });
  }
  return resolved;
}

describe('phase strategies', () => {
  it('registers the three strategies detectPhases actually uses', () => {
    expect(Object.keys(STRATEGIES).sort()).toEqual([
      'fixed_offset_after', 'global_extremum', 'nearest_local_extremum_back',
    ]);
  });

  it('covers every strategy the basketball skill declares', () => {
    for (const decl of skill.phases) {
      expect(typeof STRATEGIES[decl.strategy], `phase ${decl.name}`).toBe('function');
    }
  });

  it('resolveStrategy throws a pointed error for an unknown name', () => {
    expect(() => resolveStrategy('nope')).toThrow(/unknown phase strategy "nope"/);
  });

  // keyEvents.ts's PHASE_DECLS is a hand transcription of the JSON's phases[],
  // and pipeline/ may not read the filesystem, so the two copies can only be
  // held together from a test. STRUCTURAL on purpose: comparing detected frames
  // instead would miss a drift that rounds to the same index (seconds 0.31 vs
  // 0.3 at 24fps is the same followThrough frame). Task 5 deletes PHASE_DECLS
  // and this assertion is its deletion proof.
  it('keyEvents.ts PHASE_DECLS is identical to the skill file phases[]', () => {
    expect(PHASE_DECLS).toEqual(skill.phases);
  });
});

// R4: nearestLocalMaxBackward only ever searches for a MAX. A skill declaring
// `extremum: "min"` would otherwise get a max search and silently wrong
// phases, so the parameter has to be honoured or refused - never ignored.
describe('nearest_local_extremum_back - declared extremum must be honoured', () => {
  const args = {
    features: [],
    idxs: [0, 1, 2],
    signalMap: new Map([[0, 1], [1, 2], [2, 3]]),
    signalOf: (i: number) => i,
    fps: 24,
    params: { from: 'release', extremum: 'min' } as Record<string, string | number>,
    resolved: { release: 2 },
  };

  it('throws rather than silently running a max search for extremum: "min"', () => {
    expect(() => STRATEGIES.nearest_local_extremum_back!(args))
      .toThrow(/only supports extremum "max"/);
  });

  it('names the offending value in the error', () => {
    expect(() => STRATEGIES.nearest_local_extremum_back!(args)).toThrow(/"min"/);
  });

  it('accepts the declared "max"', () => {
    expect(() => STRATEGIES.nearest_local_extremum_back!({
      ...args, params: { from: 'release', extremum: 'max' },
    })).not.toThrow();
  });
});

// The extraction guarantee: strategies driven by the basketball declaration
// must reproduce detectPhases frame-for-frame on a real clip. Synthetic
// curves cannot catch a difference that only shows on noisy real data
// (CLAUDE.md: a real-clip assertion beats a synthetic one).
describe('reproduces detectPhases exactly on real clips', () => {
  it('free-throw-right', () => {
    const features = extractFeatureSeries(REAL_CLIP_FRAMES, REAL_CLIP_SIDE);
    const fromDeclaration = locatePhasesFromDeclaration(skill.phases, features, REAL_CLIP_FPS);
    const fromDetectPhases = detectPhases(features, REAL_CLIP_FPS);

    expect(fromDeclaration).toEqual({ ...fromDetectPhases });
    // Pinned so the equality above cannot pass by both sides degenerating.
    expect(fromDetectPhases).toEqual({ setup: 78, dip: 93, release: 115, followThrough: 122 });
  });

  // The clip whose release sits on a sharp V-shaped minimum - the case the
  // clipped smoothing window in nearestLocalMaxBackward exists for. If the
  // helper were rewritten from its comments rather than moved, this is the
  // clip that would disagree.
  it('free-throw-woman-right (sharp-minimum release)', () => {
    const frames = realWomanRight as unknown as FrameLandmarks[];
    const { side } = resolveLaterality(frames, BASKETBALL_LATERALITY_CONFIG);
    const features = extractFeatureSeries(frames, side);
    const fromDeclaration = locatePhasesFromDeclaration(skill.phases, features, 30);
    const fromDetectPhases = detectPhases(features, 30);

    expect(fromDeclaration).toEqual({ ...fromDetectPhases });
    expect(fromDetectPhases.dip).not.toBe(fromDetectPhases.release);
    expect(fromDetectPhases.setup).toBeLessThan(fromDetectPhases.dip);
  });
});

describe('individual strategies on real-clip signals', () => {
  const features = extractFeatureSeries(REAL_CLIP_FRAMES, REAL_CLIP_SIDE);
  const idxs: number[] = [];
  features.forEach((f, i) => {
    if (f) idxs.push(i);
  });
  const wristY = new Map<number, number>(idxs.map((i) => [i, features[i]!.wristYImage]));
  const base = {
    features, idxs, signalMap: wristY, signalOf: (i: number) => wristY.get(i)!, fps: REAL_CLIP_FPS,
  };

  // Image y is 0 at the top of the frame, so the MINIMUM wristY is the highest
  // hands - release. Locking the direction in: a "corrected" max would score
  // the lowest hands in the clip.
  it('global_extremum with extremum: "min" finds the argmin of the signal', () => {
    const found = STRATEGIES.global_extremum!({
      ...base, params: { signal: 'wristY', extremum: 'min' }, resolved: {},
    });
    let expected = idxs[0]!;
    for (const i of idxs) if (wristY.get(i)! < wristY.get(expected)!) expected = i;
    expect(found).toBe(expected);
  });

  it('global_extremum with extremum: "max" finds the argmax of the same signal', () => {
    const found = STRATEGIES.global_extremum!({
      ...base, params: { signal: 'wristY', extremum: 'max' }, resolved: {},
    });
    let expected = idxs[0]!;
    for (const i of idxs) if (wristY.get(i)! > wristY.get(expected)!) expected = i;
    expect(found).toBe(expected);
    expect(found).not.toBe(STRATEGIES.global_extremum!({
      ...base, params: { signal: 'wristY', extremum: 'min' }, resolved: {},
    }));
  });

  it('global_extremum throws rather than guessing at an unknown extremum', () => {
    expect(() => STRATEGIES.global_extremum!({
      ...base, params: { signal: 'wristY', extremum: 'lowest' }, resolved: {},
    })).toThrow(/extremum/);
  });

  it('fixed_offset_after adds seconds * fps to the anchor', () => {
    const found = STRATEGIES.fixed_offset_after!({
      ...base, params: { from: 'release', seconds: 0.3 }, resolved: { release: 100 },
    });
    expect(found).toBe(100 + Math.round(0.3 * REAL_CLIP_FPS));
  });

  it('fixed_offset_after clamps to the last detected frame instead of running past it', () => {
    const last = idxs[idxs.length - 1]!;
    const found = STRATEGIES.fixed_offset_after!({
      ...base, params: { from: 'release', seconds: 0.3 }, resolved: { release: last },
    });
    expect(found).toBe(last);
  });
});

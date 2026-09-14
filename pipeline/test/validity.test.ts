import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { checkAttemptValidity, checkReleaseIsRaise } from '../src/validity';
import { resolveLaterality } from '../src/laterality';
import { extractFeatureSeries } from '../src/features';
import { detectPhases } from '../src/keyEvents';
import { makeImageLandmarks, makeWorldLandmarks, BASKETBALL_LATERALITY_CONFIG } from './fixtures';
import * as L from '../src/landmarks';
import type { FrameLandmarks } from '../src/types';
import type { SkillDefinition } from '../src/skill';
import realRight from './fixtures/real-clip-free-throw-right.json';
import realWomanLeftRotated from './fixtures/real-clip-free-throw-woman-left.json';

const FPS = 24;

// The real skill file - loaded from disk here (test-only; pipeline/ itself
// stays filesystem-free per CLAUDE.md) so the skill-driven tests below
// exercise checkReleaseIsRaise the same way devtools/review/stages.ts
// actually does: through the skill's real frame-signal name ("wristY"),
// not the pre-Task-5 default's ("wristYImage"). Same pattern as
// skill.test.ts / strategies.test.ts.
const basketballSkill = JSON.parse(fs.readFileSync(
  path.join(
    path.dirname(new URL(import.meta.url).pathname),
    '..', '..', 'content', 'skills', 'basketball-free-throw.json',
  ),
  'utf8',
)) as SkillDefinition;

/** A frame with the shooting wrist at a given image-y, plus a fixed
 * shoulder/hip/ankle - BOTH sides, so this reads as a realistic upright
 * body (shoulder < hip < ankle in image-y) to `checkAttemptValidity`'s
 * generic orientation checks, not just to the side-specific wrist-travel
 * check that used to be the only thing reading these frames. */
function shotFrame(wristY: number, frameIdx: number, detected = true): FrameLandmarks {
  return {
    frameIdx,
    timestampMs: (frameIdx / FPS) * 1000,
    detected,
    image: makeImageLandmarks({
      [L.RIGHT_WRIST]: [0.5, wristY, 0, 1],
      [L.LEFT_SHOULDER]: [0.4, 0.3, 0, 1],
      [L.RIGHT_SHOULDER]: [0.5, 0.3, 0, 1],
      [L.LEFT_HIP]: [0.4, 0.6, 0, 1],
      [L.RIGHT_HIP]: [0.5, 0.6, 0, 1],
      [L.LEFT_ANKLE]: [0.4, 0.9, 0, 1],
      [L.RIGHT_ANKLE]: [0.5, 0.9, 0, 1], // body height ~0.6 of frame
    }),
    world: makeWorldLandmarks(),
  };
}

describe('checkAttemptValidity - degenerate input rejection', () => {
  it('rejects an empty clip', () => {
    const r = checkAttemptValidity([], 'right');
    expect(r.valid).toBe(false);
    expect(r.failure).toBe('no_frames');
    expect(r.message).toBeTruthy();
  });

  it('rejects a clip with no person detected', () => {
    const frames = Array.from({ length: 20 }, (_, i) => shotFrame(0.5, i, false));
    const r = checkAttemptValidity(frames, 'right');
    expect(r.valid).toBe(false);
    expect(r.failure).toBe('no_person');
  });

  it('rejects a clip whose only real detected run is too short to be a shot (not overall rate - see below)', () => {
    // 6 consecutive detected frames, well under MIN_SEGMENT_DETECTED_FRAMES -
    // too short to trust regardless of what the rest of a longer clip looks
    // like, which is the point: this is a per-segment floor, not a
    // whole-clip fraction.
    const frames = Array.from({ length: 20 }, (_, i) => shotFrame(0.5, i, i < 6));
    const r = checkAttemptValidity(frames, 'right');
    expect(r.valid).toBe(false);
    expect(r.failure).toBe('no_contiguous_segment');
  });

  it('accepts a clip with heavy dead time around a real shot - the actual bug this fixed', () => {
    // Confirmed live: a real ~30s attempt with solid stretches out of frame
    // before/after the shot used to get rejected by a whole-clip
    // detection-rate threshold. Here: 60 frames total, only the middle 16
    // are detected (a real shot-shaped wrist arc) - 27% overall detection,
    // well under the OLD 50% threshold, but a real shot is genuinely there.
    const wristYs = [0.6, 0.6, 0.58, 0.5, 0.4, 0.3, 0.2, 0.15, 0.15, 0.2, 0.3, 0.4, 0.5, 0.58, 0.6, 0.6];
    const dead = (i: number) => shotFrame(0.5, i, false);
    const frames = [
      ...Array.from({ length: 22 }, (_, i) => dead(i)),
      ...wristYs.map((y, i) => shotFrame(y, 22 + i)),
      ...Array.from({ length: 22 }, (_, i) => dead(38 + i)),
    ];
    const r = checkAttemptValidity(frames, 'right');
    expect(r.valid).toBe(true);
    expect(r.detectionRate).toBeCloseTo(16 / 60, 2); // still low overall - diagnostics only, not the gate
  });

  it('merges a brief mid-shot dropout instead of splitting one real shot into two too-short segments', () => {
    // A single missed frame (motion blur, brief occlusion) in the middle of
    // an otherwise continuous shot must not fail the clip - MAX_GAP_FRAMES
    // bridges it into one segment.
    const wristYs = [0.6, 0.55, 0.5, 0.4, 0.3, 0.2, 0.15, 0.2, 0.3, 0.4, 0.5, 0.55, 0.6];
    const frames = wristYs.map((y, i) => shotFrame(y, i, i !== 6)); // drop one frame mid-shot
    const r = checkAttemptValidity(frames, 'right');
    expect(r.valid).toBe(true);
  });

  it('rejects someone standing still (no meaningful wrist travel)', () => {
    const frames = Array.from({ length: 30 }, (_, i) => shotFrame(0.55 + (i % 2) * 0.005, i)); // jitter only
    const r = checkAttemptValidity(frames, 'right');
    expect(r.valid).toBe(false);
    expect(r.failure).toBe('insufficient_wrist_travel');
  });

  it('accepts a clip with a real shot-shaped wrist arc', () => {
    // wrist travels from hip height (0.6) up past the head (0.15) - well
    // over the body-fraction threshold
    const wristYs = [0.6, 0.6, 0.58, 0.5, 0.4, 0.3, 0.2, 0.15, 0.2, 0.3, 0.5, 0.6];
    const frames = wristYs.map((y, i) => shotFrame(y, i));
    const r = checkAttemptValidity(frames, 'right');
    expect(r.valid).toBe(true);
    expect(r.failure).toBeNull();
  });

  it('rejects a clip whose tracked body is wider than it is tall (sideways footage)', () => {
    // A body lying on its side in image space: shoulders/wrists spread wide
    // on the x-axis, ankles/hips close together vertically - the inverse of
    // a standing person's bounding box. Mirrors the real, confirmed shape of
    // real-clip-free-throw-woman-left (see the real-clip test below).
    const frames = Array.from({ length: 20 }, (_, i) => ({
      frameIdx: i,
      timestampMs: (i / FPS) * 1000,
      detected: true,
      image: makeImageLandmarks({
        [L.RIGHT_SHOULDER]: [0.2, 0.5, 0, 1],
        [L.LEFT_SHOULDER]: [0.25, 0.55, 0, 1],
        [L.RIGHT_HIP]: [0.5, 0.5, 0, 1],
        [L.LEFT_HIP]: [0.5, 0.55, 0, 1],
        [L.RIGHT_ANKLE]: [0.8, 0.5, 0, 1],
        [L.LEFT_ANKLE]: [0.8, 0.45, 0, 1],
        [L.RIGHT_WRIST]: [0.1, 0.5, 0, 1],
        [L.LEFT_WRIST]: [0.15, 0.6, 0, 1],
      }),
      world: makeWorldLandmarks(),
    }));
    const r = checkAttemptValidity(frames, 'right');
    expect(r.valid).toBe(false);
    expect(r.failure).toBe('clip_appears_rotated');
  });

  it('rejects a clip that is upside down (same aspect ratio as upright, so the sideways check above cannot catch it)', () => {
    // Shoulders BELOW hips BELOW ankles in image-y - a 180-degree rotation
    // of a normal standing frame. Width/height are unchanged by a 180
    // rotation, so MIN_BODY_ASPECT_RATIO alone would wave this through.
    const frames = Array.from({ length: 20 }, (_, i) => ({
      frameIdx: i,
      timestampMs: (i / FPS) * 1000,
      detected: true,
      image: makeImageLandmarks({
        [L.LEFT_SHOULDER]: [0.4, 0.9, 0, 1],
        [L.RIGHT_SHOULDER]: [0.5, 0.9, 0, 1],
        [L.LEFT_HIP]: [0.4, 0.6, 0, 1],
        [L.RIGHT_HIP]: [0.5, 0.6, 0, 1],
        [L.LEFT_ANKLE]: [0.4, 0.3, 0, 1],
        [L.RIGHT_ANKLE]: [0.5, 0.3, 0, 1],
        [L.RIGHT_WRIST]: [0.5, 0.5, 0, 1],
      }),
      world: makeWorldLandmarks(),
    }));
    const r = checkAttemptValidity(frames, 'right');
    expect(r.valid).toBe(false);
    expect(r.failure).toBe('clip_appears_upside_down');
  });

  it('does not reject a real shot for one momentary upside-down-looking frame (majority vote, not any-frame)', () => {
    // A real clip's head can briefly dip low enough to distort a per-frame
    // reading (measured on real footage - see isUprightFrame's doc comment).
    // A single inverted frame among many upright ones must not fail the clip.
    const wristYs = [0.6, 0.6, 0.58, 0.5, 0.4, 0.3, 0.2, 0.15, 0.2, 0.3, 0.5, 0.6];
    const frames = wristYs.map((y, i) => shotFrame(y, i));
    frames[3] = {
      ...frames[3]!,
      image: makeImageLandmarks({
        [L.LEFT_SHOULDER]: [0.4, 0.9, 0, 1],
        [L.RIGHT_SHOULDER]: [0.5, 0.9, 0, 1],
        [L.LEFT_HIP]: [0.4, 0.6, 0, 1],
        [L.RIGHT_HIP]: [0.5, 0.6, 0, 1],
        [L.LEFT_ANKLE]: [0.4, 0.3, 0, 1],
        [L.RIGHT_ANKLE]: [0.5, 0.3, 0, 1],
        [L.RIGHT_WRIST]: [0.5, 0.5, 0, 1],
      }),
    };
    const r = checkAttemptValidity(frames, 'right');
    expect(r.valid).toBe(true);
  });

  it('reports scale-invariant travel: a shooter far from the camera still passes', () => {
    // everything scaled to half size (person appears smaller/farther) but
    // the same shot proportions - must still pass
    const wristYs = [0.55, 0.5, 0.45, 0.4, 0.375, 0.4, 0.45, 0.5];
    const frames = wristYs.map((y, i) => ({
      frameIdx: i,
      timestampMs: (i / FPS) * 1000,
      detected: true,
      image: makeImageLandmarks({
        [L.RIGHT_WRIST]: [0.5, y, 0, 1],
        [L.LEFT_SHOULDER]: [0.4, 0.45, 0, 1],
        [L.RIGHT_SHOULDER]: [0.5, 0.45, 0, 1],
        [L.LEFT_HIP]: [0.4, 0.6, 0, 1],
        [L.RIGHT_HIP]: [0.5, 0.6, 0, 1],
        [L.LEFT_ANKLE]: [0.4, 0.75, 0, 1],
        [L.RIGHT_ANKLE]: [0.5, 0.75, 0, 1], // body height 0.3 (small/far)
      }),
      world: makeWorldLandmarks(),
    }));
    const r = checkAttemptValidity(frames, 'right');
    // wrist travel 0.175 / body 0.3 = 0.58 > threshold
    expect(r.valid).toBe(true);
  });
});

describe('checkReleaseIsRaise', () => {
  it('accepts when release wrist is higher (smaller image-y) than setup', () => {
    const features = extractFeatureSeries(
      [shotFrame(0.6, 0), shotFrame(0.2, 1)],
      'right',
    );
    const r = checkReleaseIsRaise(features, 0, 1, 'wristYImage');
    expect(r.valid).toBe(true);
  });

  it('rejects when the "release" is not actually higher than setup', () => {
    const features = extractFeatureSeries(
      [shotFrame(0.3, 0), shotFrame(0.6, 1)], // wrist went DOWN
      'right',
    );
    const r = checkReleaseIsRaise(features, 0, 1, 'wristYImage');
    expect(r.valid).toBe(false);
    expect(r.failure).toBe('no_arm_raise');
  });

  it('throws a pointed error rather than silently comparing undefined when wristSignal is not a declared frame signal', () => {
    // Regression for #11: devtools/review/stages.ts used to call this with
    // no signal parameter at all, hardcoding the pre-Task-5 default name
    // "wristYImage" inside checkReleaseIsRaise itself - wrong for a real
    // skill file, which names the same signal "wristY". Both sides then
    // evaluated to `undefined`, `undefined >= undefined` was `false`, and
    // the gate passed every attempt regardless of whether an arm-raise
    // actually happened. This asserts the fix: an unresolvable signal name
    // fails loudly instead of silently comparing undefined.
    const features = extractFeatureSeries(
      [shotFrame(0.6, 0), shotFrame(0.2, 1)],
      'right',
    );
    expect(() => checkReleaseIsRaise(features, 0, 1, 'wristY')).toThrow(/frame signal "wristY" was not found/);
  });

  describe('on the skill-driven path (real skill file, not the pre-Task-5 default)', () => {
    // The real skill declares the wrist-height frame signal as "wristY"
    // (content/skills/basketball-free-throw.json's frameSignals[]), not
    // "wristYImage" - extract features through that skill, exactly like
    // devtools/review/stages.ts does via Task 7's skill parameter.
    it('rejects a skill-driven "release" that is not actually higher than setup', () => {
      const features = extractFeatureSeries(
        [shotFrame(0.3, 0), shotFrame(0.6, 1)], // wrist went DOWN
        'right',
        basketballSkill,
      );
      // Sanity: the real skill names the signal "wristY", not "wristYImage".
      expect(features[0]!.values.wristY).toBeDefined();
      expect(features[0]!.values.wristYImage).toBeUndefined();

      const r = checkReleaseIsRaise(features, 0, 1, 'wristY');
      expect(r.valid).toBe(false);
      expect(r.failure).toBe('no_arm_raise');
    });

    it('accepts a skill-driven release that really is higher than setup', () => {
      const features = extractFeatureSeries(
        [shotFrame(0.6, 0), shotFrame(0.2, 1)],
        'right',
        basketballSkill,
      );
      const r = checkReleaseIsRaise(features, 0, 1, 'wristY');
      expect(r.valid).toBe(true);
    });
  });
});

describe('validity gate on real captured data (must not reject good clips)', () => {
  it('passes a real, valid free-throw clip through both checks', () => {
    const frames = realRight as unknown as FrameLandmarks[];
    const { side } = resolveLaterality(frames, BASKETBALL_LATERALITY_CONFIG);

    const pre = checkAttemptValidity(frames, side);
    expect(pre.valid).toBe(true);

    const features = extractFeatureSeries(frames, side);
    const phases = detectPhases(features, FPS);
    const post = checkReleaseIsRaise(features, phases.setup, phases.release, 'wristYImage');
    expect(post.valid).toBe(true);
  });

  // Regression: this clip's pixel content is confirmed rotated ~90 degrees
  // with no rotation metadata on the container at all (see
  // realClipCoverage.test.ts's own doc comment on this fixture) - had a live
  // attempt been filmed or picked-from-library this way, the pipeline used
  // to silently measure a sideways body as upright (stanceWidthRatio 1.68,
  // kneeBend 108.8, both outlying every other real clip). Now caught before
  // any metric is computed.
  it('rejects the known sideways-encoded clip as an attempt, instead of silently scoring it', () => {
    const frames = realWomanLeftRotated as unknown as FrameLandmarks[];
    const { side } = resolveLaterality(frames, BASKETBALL_LATERALITY_CONFIG);

    const r = checkAttemptValidity(frames, side);
    expect(r.valid).toBe(false);
    expect(r.failure).toBe('clip_appears_rotated');
  });
});

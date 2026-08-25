import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { extractFeatureSeries, PROTECTED_TEST_DEFAULT_FRAME_SIGNALS } from '../src/features';
import { elbowAngle, kneeAngle, elbowFlare, stanceWidthRatio, wristYImage } from '../src/angles';
import { makeWorldLandmarks, makeImageLandmarks } from './fixtures';
import * as L from '../src/landmarks';
import type { FrameLandmarks } from '../src/types';
import type { SkillDefinition } from '../src/skill';

const skill = JSON.parse(fs.readFileSync(
  path.join(
    path.dirname(new URL(import.meta.url).pathname),
    '..', '..', 'content', 'skills', 'basketball-free-throw.json',
  ),
  'utf8',
)) as SkillDefinition;

// PROTECTED_TEST_DEFAULT_FRAME_SIGNALS (features.ts) is a hand transcription
// of the skill file's frameSignals[] - nothing else asserts the two agree.
// Compare the `fn` (measurement function) each entry resolves to, not the
// raw `name`: the two conventions legitimately use different display names
// for the same measurement (the skill names it "wristY", the pre-Task-5
// default names it "wristYImage" - see PROTECTED_TEST_DEFAULT_FRAME_SIGNALS'
// own doc comment), so comparing `name` directly would fail on a
// non-drift, by-design difference. Comparing `fn`, in order, is what
// actually determines what gets computed.
it('features.ts PROTECTED_TEST_DEFAULT_FRAME_SIGNALS resolves the same measurement fns, in the same order, as the skill file', () => {
  expect(PROTECTED_TEST_DEFAULT_FRAME_SIGNALS.map((d) => d.fn)).toEqual(skill.frameSignals.map((d) => d.fn));
});

function detectedFrame(overrides: {
  world?: Partial<Record<number, [number, number, number]>>;
  image?: Partial<Record<number, [number, number, number, number]>>;
} = {}): FrameLandmarks {
  return {
    frameIdx: 7,
    timestampMs: 123,
    detected: true,
    world: makeWorldLandmarks(overrides.world),
    image: makeImageLandmarks(overrides.image),
  };
}

describe('extractFeatureSeries - null-mapping for undetected/incomplete frames', () => {
  it('maps a frame with detected=false to null', () => {
    const frames: FrameLandmarks[] = [{ frameIdx: 0, timestampMs: 0, detected: false }];
    expect(extractFeatureSeries(frames, 'right')).toEqual([null]);
  });

  it('maps a detected frame missing world landmarks to null', () => {
    const frames: FrameLandmarks[] = [{ frameIdx: 0, timestampMs: 0, detected: true, image: makeImageLandmarks() }];
    expect(extractFeatureSeries(frames, 'right')).toEqual([null]);
  });

  it('maps a detected frame missing image landmarks to null', () => {
    const frames: FrameLandmarks[] = [{ frameIdx: 0, timestampMs: 0, detected: true, world: makeWorldLandmarks() }];
    expect(extractFeatureSeries(frames, 'right')).toEqual([null]);
  });
});

describe('extractFeatureSeries - computed values match the underlying angles.ts functions', () => {
  const world = {
    [L.RIGHT_SHOULDER]: [0, 0, 0] as [number, number, number],
    [L.RIGHT_ELBOW]: [0.3, -0.2, 0] as [number, number, number],
    [L.RIGHT_WRIST]: [0.5, -0.6, 0.1] as [number, number, number],
    [L.RIGHT_HIP]: [0, 1, 0] as [number, number, number],
    [L.RIGHT_KNEE]: [0.1, 1.5, 0] as [number, number, number],
    [L.RIGHT_ANKLE]: [0.1, 2, 0] as [number, number, number],
    [L.LEFT_ANKLE]: [-0.2, 2, 0] as [number, number, number],
    [L.LEFT_SHOULDER]: [-0.4, 0, 0] as [number, number, number],
  };
  const frame = detectedFrame({ world });

  it('carries frameIdx/timestampMs through unchanged', () => {
    const [feature] = extractFeatureSeries([frame], 'right');
    expect(feature!.frameIdx).toBe(7);
    expect(feature!.timestampMs).toBe(123);
  });

  it('matches angles.ts directly for elbowAngle/kneeAngle/elbowFlare/stanceWidthRatio/wristYImage', () => {
    const [feature] = extractFeatureSeries([frame], 'right');
    expect(feature!.values.elbowAngle).toBe(elbowAngle(frame.world!, 'right'));
    expect(feature!.values.kneeAngle).toBe(kneeAngle(frame.world!, 'right'));
    expect(feature!.values.elbowFlare).toBe(elbowFlare(frame.world!, 'right'));
    expect(feature!.values.stanceWidthRatio).toBe(stanceWidthRatio(frame.world!));
    expect(feature!.values.wristYImage).toBe(wristYImage(frame.image!, 'right'));
  });

  it('selects left-side landmarks when side="left"', () => {
    const leftWorld = { ...world, [L.LEFT_SHOULDER]: [-0.4, 0, 0] as [number, number, number], [L.LEFT_ELBOW]: [-0.3, -0.2, 0] as [number, number, number], [L.LEFT_WRIST]: [-0.5, -0.6, 0.1] as [number, number, number] };
    const leftFrame = detectedFrame({ world: leftWorld });
    const [feature] = extractFeatureSeries([leftFrame], 'left');
    expect(feature!.values.elbowAngle).toBe(elbowAngle(leftFrame.world!, 'left'));
  });
});

describe('extractFeatureSeries - per-group visibility is the MIN across that group\'s specific landmarks', () => {
  it('armVisibility is the min of shoulder/elbow/wrist visibility for the given side, not e.g. the mean', () => {
    const frame = detectedFrame({
      image: { [L.RIGHT_SHOULDER]: [0, 0, 0, 0.9], [L.RIGHT_ELBOW]: [0, 0, 0, 0.2], [L.RIGHT_WRIST]: [0, 0, 0, 0.8] },
    });
    const [feature] = extractFeatureSeries([frame], 'right');
    expect(feature!.values.armVisibility).toBeCloseTo(0.2, 5);
  });

  it('legVisibility is the min of hip/knee/ankle visibility for the given side', () => {
    const frame = detectedFrame({
      image: { [L.RIGHT_HIP]: [0, 0, 0, 0.7], [L.RIGHT_KNEE]: [0, 0, 0, 0.6], [L.RIGHT_ANKLE]: [0, 0, 0, 0.1] },
    });
    const [feature] = extractFeatureSeries([frame], 'right');
    expect(feature!.values.legVisibility).toBeCloseTo(0.1, 5);
  });

  it('stanceVisibility is the min across BOTH ankles and BOTH shoulders regardless of side', () => {
    const frame = detectedFrame({
      image: {
        [L.LEFT_ANKLE]: [0, 0, 0, 0.9],
        [L.RIGHT_ANKLE]: [0, 0, 0, 0.85],
        [L.LEFT_SHOULDER]: [0, 0, 0, 0.15],
        [L.RIGHT_SHOULDER]: [0, 0, 0, 0.95],
      },
    });
    const [rightFeature] = extractFeatureSeries([frame], 'right');
    const [leftFeature] = extractFeatureSeries([frame], 'left');
    expect(rightFeature!.values.stanceVisibility).toBeCloseTo(0.15, 5);
    expect(leftFeature!.values.stanceVisibility).toBeCloseTo(0.15, 5);
  });
});

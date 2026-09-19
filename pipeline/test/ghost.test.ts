import { describe, expect, it } from 'vitest';
import { ghostPose, type Point2 } from '../src/ghost';
import { LEFT_HIP, LEFT_SHOULDER, LEFT_WRIST, RIGHT_HIP, RIGHT_SHOULDER, RIGHT_WRIST } from '../src/landmarks';
import athleteClip from './fixtures/real-clip-tennis-forehand-dimitrov-rep1.json';
import reference from './fixtures/real-clip-tennis-forehand-ref-0a52c4f9e0.json';

/** A 33-point pose where every point sits at the torso centre except the ones set. */
function pose(overrides: Record<number, Point2>): Point2[] {
  const points: Point2[] = Array.from({ length: 33 }, () => [0.5, 0.5]);
  for (const [i, p] of Object.entries(overrides)) points[Number(i)] = p;
  return points;
}

const athlete = pose({
  [LEFT_SHOULDER]: [0.45, 0.3], [RIGHT_SHOULDER]: [0.55, 0.3],
  [LEFT_HIP]: [0.46, 0.5], [RIGHT_HIP]: [0.54, 0.5],
  [LEFT_WRIST]: [0.3, 0.4], [RIGHT_WRIST]: [0.7, 0.2],
});

function midHip(p: Point2[]): Point2 { return [(p[LEFT_HIP][0] + p[RIGHT_HIP][0]) / 2, (p[LEFT_HIP][1] + p[RIGHT_HIP][1]) / 2]; }

describe('ghostPose', () => {
  it('maps a same-pose reference, shifted and twice the size, exactly onto the athlete', () => {
    const ref = athlete.map(([x, y]) => [0.2 + (x - 0.5) * 2, 0.1 + (y - 0.5) * 2] as Point2);
    const ghost = ghostPose(athlete, 1, ref, 1, false)!;
    ghost.forEach((p, i) => { expect(p[0]).toBeCloseTo(athlete[i][0], 9); expect(p[1]).toBeCloseTo(athlete[i][1], 9); });
  });

  it('accounts for different image aspects (portrait athlete, landscape reference)', () => {
    // Same pose in PIXELS: the reference's x values are compressed by 9/16 / (16/9).
    const athleteAspect = 9 / 16;
    const referenceAspect = 16 / 9;
    const ref = athlete.map(([x, y]) => [x * athleteAspect / referenceAspect, y] as Point2);
    const ghost = ghostPose(athlete, athleteAspect, ref, referenceAspect, false)!;
    ghost.forEach((p, i) => { expect(p[0]).toBeCloseTo(athlete[i][0], 9); expect(p[1]).toBeCloseTo(athlete[i][1], 9); });
  });

  it('mirrors a reference of the opposite side: the hitting wrist lands on the athlete side', () => {
    const mirrored = athlete.map(([x, y]) => [1 - x, y] as Point2);
    // Swap the labels too, as a real opposite-handed player would have them.
    [[LEFT_SHOULDER, RIGHT_SHOULDER], [LEFT_HIP, RIGHT_HIP], [LEFT_WRIST, RIGHT_WRIST]].forEach(([a, b]) => { const t = mirrored[a]; mirrored[a] = mirrored[b]; mirrored[b] = t; });
    const ghost = ghostPose(athlete, 1, mirrored, 1, true)!;
    expect(ghost[RIGHT_WRIST][0]).toBeCloseTo(athlete[RIGHT_WRIST][0], 9);
    expect(ghost[LEFT_WRIST][0]).toBeCloseTo(athlete[LEFT_WRIST][0], 9);
  });

  it('returns null when a torso landmark is missing', () => {
    const broken = athlete.slice(0, RIGHT_HIP); // no RIGHT_HIP
    expect(ghostPose(broken, 1, athlete, 1, false)).toBeNull();
    expect(ghostPose(athlete, 1, broken, 1, false)).toBeNull();
  });

  it('returns null for a degenerate (collapsed) torso', () => {
    const collapsed = pose({});
    expect(ghostPose(athlete, 1, collapsed, 1, false)).toBeNull();
  });

  it('on a real clip vs a real reference: anchors on the mid-hip and matches torso length', () => {
    const toPoints = (frames: Array<{ detected: boolean; image?: number[][] }>): Point2[] => {
      const frame = frames.find((f) => f.detected && f.image)!;
      return frame.image!.map(([x, y]) => [x, y] as Point2);
    };
    const you = toPoints(athleteClip.results as never);
    const ref = toPoints(reference.frames as never);
    const youAspect = athleteClip.width / athleteClip.height; // 790x480, from the fixture itself
    // The reference fixture carries no dimensions; 16:9 is the broadcast source's shape.
    const ghost = ghostPose(you, youAspect, ref, 16 / 9, false)!;
    expect(ghost).not.toBeNull();
    expect(midHip(ghost)[0]).toBeCloseTo(midHip(you)[0], 6);
    expect(midHip(ghost)[1]).toBeCloseTo(midHip(you)[1], 6);
    const torso = (p: Point2[]) => Math.hypot(
      ((p[LEFT_SHOULDER][0] + p[RIGHT_SHOULDER][0]) / 2 - midHip(p)[0]) * youAspect,
      (p[LEFT_SHOULDER][1] + p[RIGHT_SHOULDER][1]) / 2 - midHip(p)[1],
    );
    expect(torso(ghost) / torso(you)).toBeGreaterThan(0.95);
    expect(torso(ghost) / torso(you)).toBeLessThan(1.05);
  });
});

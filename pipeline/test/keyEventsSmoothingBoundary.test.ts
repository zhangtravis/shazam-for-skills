import { describe, expect, it } from 'vitest';
import { detectPhases } from '../src/keyEvents';
import { analyzeReferenceClip } from '../src/analyzeReferenceClip';
import { BASKETBALL_LATERALITY_CONFIG } from './fixtures';
import type { FrameFeatures, FrameLandmarks } from '../src/types';
import realWomanRight from './fixtures/real-clip-free-throw-woman-right.json';

const FPS = 24;

function series(wristY: number[], knee: number[]): (FrameFeatures | null)[] {
  return wristY.map((y, i) => ({
    frameIdx: i,
    timestampMs: (i / FPS) * 1000,
    wristYImage: y,
    kneeAngle: knee[i],
    elbowAngle: 100,
    elbowFlare: 10,
    stanceWidthRatio: 1,
    armVisibility: 1,
    legVisibility: 1,
    stanceVisibility: 1,
  }));
}

describe('nearestLocalMaxBackward - centered-smoothing boundary regression', () => {
  it('does not let a sharp V-shaped minimum at release collapse dip onto release', () => {
    // A fast, narrow release (frames 8-9 are the true minimum) immediately
    // followed by an equally fast rebound. A centered 5-frame smoothing
    // window evaluated AT the raw minimum blends in that post-release
    // rebound and can come out HIGHER than the window one frame earlier,
    // which are: reversal-detection walking backward from release breaks
    // on its very first comparison and dip == release, even though a real,
    // shallower turnaround exists further back at frame 3.
    const wristY = [0.50, 0.48, 0.44, 0.50, 0.49, 0.30, 0.15, 0.05, 0.01, 0.02, 0.20, 0.45, 0.55, 0.56];
    const knee = new Array(wristY.length).fill(170);
    const phases = detectPhases(series(wristY, knee), FPS);
    expect(phases.release).toBe(8); // global min of wristY, unaffected
    expect(phases.dip).not.toBe(phases.release);
    expect(phases.dip).toBe(2); // the real turnaround, further back
  });

  it('reproduces the fix on real captured data (regression: free-throw-woman-right, previously setup=dip=release=88)', () => {
    const frames = realWomanRight as unknown as FrameLandmarks[];
    const analysis = analyzeReferenceClip(frames, BASKETBALL_LATERALITY_CONFIG);

    // Visually verified against rendered stills: the true dip (deep knee
    // bend, ball at chest) sits well before release, and setup (straight
    // pre-dip stance) sits before that. Before the fix, all three phases
    // collapsed onto frame 86 (the release frame in this run - the exact
    // frame number shifts slightly with laterality/canonicalization, but the
    // qualitative property this test locks in is that they must NOT collapse).
    expect(analysis.phases.dip).not.toBe(analysis.phases.release);
    expect(analysis.phases.setup).not.toBe(analysis.phases.release);
    expect(analysis.phases.setup).toBeLessThan(analysis.phases.dip);
    expect(analysis.phases.dip).toBeLessThan(analysis.phases.release);
  });
});

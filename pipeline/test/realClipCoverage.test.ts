import { describe, expect, it } from 'vitest';
import { analyzeReferenceClip } from '../src/analyzeReferenceClip';
import { BASKETBALL_LATERALITY_CONFIG } from './fixtures';
import type { FrameLandmarks } from '../src/types';
import realRight3 from './fixtures/real-clip-free-throw-right3.json';
import realWomanLeft from './fixtures/real-clip-free-throw-woman-left.json';
import realWomanLeft2 from './fixtures/real-clip-free-throw-woman-left2.json';
import realWomanLeft3 from './fixtures/real-clip-free-throw-woman-left3.json';
import realWomanTopRight from './fixtures/real-clip-free-throw-woman-top-right.json';

// Expands real-clip coverage beyond the 4 fixtures #41's SMOOTHING_WINDOW fix
// was tuned against (right/right2/back/woman-right - see keyEvents.test.ts).
// The point of this file is generalization: does the fix (and the pipeline
// generally) hold on clips it was never looked at while being built. Two of
// the five clips below surfaced real, worth-flagging anomalies rather than
// clean passes - documented as regression anchors on the CURRENT behavior,
// not silently made to look clean. See each describe block.

describe('real-clip-free-throw-right3 (clean - generalizes correctly)', () => {
  it('resolves a confident right-side pick with sane phase ordering and metrics', () => {
    const analysis = analyzeReferenceClip(realRight3 as unknown as FrameLandmarks[], BASKETBALL_LATERALITY_CONFIG);
    expect(analysis.side).toBe('right');
    expect(analysis.lateralityConfident).toBe(true);
    expect(analysis.phases.setup).toBeLessThan(analysis.phases.dip);
    expect(analysis.phases.dip).toBeLessThan(analysis.phases.release);
    expect(analysis.phases.release).toBeLessThan(analysis.phases.followThrough);
    // All within the range the 4 original fixtures span - see keyEvents.test.ts
    // and analyzeReferenceClip.test.ts's own sanity bounds.
    expect(analysis.metrics.elbowAngle.value).toBeCloseTo(110, 0);
    expect(analysis.metrics.kneeBend.value).toBeCloseTo(166, 0);
    expect(analysis.metrics.releaseElbowExtension.value).toBeGreaterThan(120);
  });
});

describe('real-clip-free-throw-woman-left2 / woman-top-right (setup===dip on a genuine no-distinct-dip motion, not a #41-style collapse)', () => {
  it('woman-left2: collapses setup onto dip, but at a straight-leg value in family with the other accepted collapse (free-throw-back)', () => {
    const analysis = analyzeReferenceClip(realWomanLeft2 as unknown as FrameLandmarks[], BASKETBALL_LATERALITY_CONFIG);
    expect(analysis.lateralityConfident).toBe(true);
    expect(analysis.phases.setup).toBe(analysis.phases.dip);
    expect(analysis.phases.dip).toBeLessThan(analysis.phases.release);
    // kneeBend near-straight (168.75) here, 165-170 on right2/back - this is
    // the docs/PIPELINE.md #6.4 "no distinct static dip" case, not #41's
    // plateau-jitter collapse (which read an anomalous elbowAngle, not a
    // knee value already seen elsewhere).
    expect(analysis.metrics.kneeBend.value).toBeGreaterThan(160);
  });

  it('woman-top-right: dip lands on a mid-dribble frame, not a shot-prep dip - documented per docs/PIPELINE.md 6.4, not tuned around', () => {
    const analysis = analyzeReferenceClip(realWomanTopRight as unknown as FrameLandmarks[], BASKETBALL_LATERALITY_CONFIG);
    expect(analysis.lateralityConfident).toBe(true);
    expect(analysis.phases.setup).toBe(analysis.phases.dip);
    expect(analysis.phases.dip).toBeLessThan(analysis.phases.release);
    // Flagged, not fixed: followThroughHold reads ~2.56s here vs 0.08-0.67s
    // on every other real clip checked (an order of magnitude higher). The
    // follow-through still (rendered separately, not part of this suite)
    // shows BOTH arms raised, not a single-hand hold - this may be
    // action-shot/non-free-throw footage (SESSION-NOTES 2026-08-05 already
    // flagged some downloaded clips as "light indoor form reps" rather than
    // full free throws) rather than a pipeline bug. Asserted as a documented
    // known-anomalous value, not silently accepted as clean.
    expect(analysis.metrics.followThroughHold.value).toBeGreaterThan(2);
  });
});

describe('real-clip-free-throw-woman-left (KNOWN ANOMALOUS INPUT - source video is filmed/encoded sideways)', () => {
  it('documents current behavior on a 90-degree-rotated source clip - not a clean fixture', () => {
    // Confirmed independently with a raw `ffmpeg -ss ... -frames:v 1` grab
    // (bypassing this repo's code entirely): the clip's pixel content itself
    // is rotated ~90 degrees (court floor lines run vertically), and ffprobe
    // reports NO rotation side-data/tag on the container - there is nothing
    // for a rotation-metadata fix to read. docs/PIPELINE.md section 2
    // explicitly warns to verify against a portrait clip; this is the first
    // clip in this repo's fixtures where that warning's failure mode is real,
    // not hypothetical. MediaPipe still returns detected:true on essentially
    // every frame (144/144) with no error, so nothing in the current
    // pipeline notices - it silently measures a sideways body as if
    // upright. stanceWidthRatio (1.68) and kneeBend (108.8) both fall
    // outside every other real clip's range (0.58-1.22 and 108-171 with
    // this being the low outlier) - plausibly a symptom of the rotation,
    // not independent noise. This is a real generalization/robustness gap
    // worth its own issue (detect and reject/correct a sideways clip), not
    // fixed here.
    const analysis = analyzeReferenceClip(realWomanLeft as unknown as FrameLandmarks[], BASKETBALL_LATERALITY_CONFIG);
    expect(analysis.side).toBe('left');
    expect(analysis.lateralityConfident).toBe(true);
    expect(analysis.metrics.stanceWidthRatio.value).toBeGreaterThan(1.5);
  });
});

describe('real-clip-free-throw-woman-left3 (borderline laterality margin - now correctly abstains, not confirmed broken otherwise)', () => {
  it('abstains on laterality (root-caused via the on-device parity experiment) but still documents an unusually bent release elbow', () => {
    // marginRatio here is ~2.2% - thinner than every other newly-added clip
    // (16-17.6%), with no hallucinated-tail confound at all (144/144 frames
    // confidently tracked both sides throughout). It cleared the OLD 1%
    // CONFIDENCE_MARGIN_RATIO floor and independently flipped sides between
    // Python (`left`) and iOS (`right`) extraction of the SAME clip - direct
    // evidence the floor was too low to separate "genuinely decisive" from
    // "coin-flip-adjacent" (see laterality.ts's doc comment, now 5%).
    // `analyzeReferenceClip` still computes `side`/`metrics` regardless of
    // confidence (a curated clip has no hard validity gate) - a caller
    // aggregating into a band MUST still check `lateralityConfident` and
    // exclude this clip, which `rebuildReferenceBand` already does.
    // releaseElbowExtension reads ~109 deg, well below the 126-155 deg range
    // every other clip in this suite lands in - release is supposed to be
    // the single most reliable, visually unambiguous phase (docs/PIPELINE.md
    // 6.5: near-full elbow extension). Kept as a documented anomaly, not
    // confirmed as a bug - this clip is excluded from any real band anyway.
    const analysis = analyzeReferenceClip(realWomanLeft3 as unknown as FrameLandmarks[], BASKETBALL_LATERALITY_CONFIG);
    expect(analysis.side).toBe('left');
    expect(analysis.lateralityConfident).toBe(false);
    expect(analysis.metrics.releaseElbowExtension.value).toBeLessThan(120);
  });
});

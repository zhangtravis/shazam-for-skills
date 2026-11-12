import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { REPO_ROOT } from './trackReferencesProcess';
import {
  A10_USD_PER_SECOND, MEASURED_GPU_SECONDS_PER_CALL, MEASURED_GPU_SECONDS_PER_CLIP_SECOND, compareWithPrevious, estimateSpend,
  formatClipEntry, formatSpendPreview, parseRunReport, resultDifferences, resultOf, type ClipResult, type RunReport,
} from './trackReferencesReport';

const result = (overrides: Partial<ClipResult> = {}): ClipResult => ({
  phases: { ready: 19, contact: 47 }, side: 'right', lateralityConfident: true, lateralityMargin: { basis: 'both_limbs', marginRatio: 0.42 },
  metrics: { elbowAngleAtContact: { phase: 'contact', value: 112.1 } }, fps: 30, canonicalYawDegrees: 0, ...overrides,
});

it('prices GPU time at the A10 rate tracker/README.md documents', () => {
  const readme = readFileSync(path.join(REPO_ROOT, 'tracker', 'README.md'), 'utf8');
  expect(readme).toContain(`Nvidia A10 at $${A10_USD_PER_SECOND} per second`);
});

describe('estimateSpend', () => {
  it('prices every clip at the README A10 rate, pessimistically, and bounds the worst case by the 960 s cancel', () => {
    const estimate = estimateSpend([2.6, 1.7]);
    const gpuSeconds = 2 * MEASURED_GPU_SECONDS_PER_CALL + (2.6 + 1.7) * MEASURED_GPU_SECONDS_PER_CLIP_SECOND;
    expect(A10_USD_PER_SECOND).toBe(0.000306);
    expect(estimate).toMatchObject({ clips: 2, videoSeconds: 4.3, unknownClips: 0 });
    expect(estimate.estimatedGpuSeconds).toBeCloseTo(gpuSeconds);
    expect(estimate.estimatedUsd).toBeCloseTo(gpuSeconds * 0.000306);
    expect(estimate.worstCaseUsd).toBeCloseTo(2 * 960 * 0.000306);
    // Pessimistic: above both live A10 measurements (51.0 GPU s for 2.6 s, 65.3 GPU s for ~1.7 s).
    expect(estimate.estimatedGpuSeconds).toBeGreaterThan(51.0 + 65.3);
  });

  it('counts a clip of unknown length at the worst case', () => {
    expect(estimateSpend([undefined]).estimatedGpuSeconds).toBe(960);
    expect(estimateSpend([undefined, 3])).toMatchObject({ unknownClips: 1, videoSeconds: 3 });
  });
});

describe('formatSpendPreview', () => {
  it('prints clip count, video seconds, the estimate, the worst case and this cycle\'s Modal usage', () => {
    const text = formatSpendPreview('tennis-forehand', estimateSpend([2.6, 1.7]), { meteredUsd: 0.16 }).join('\n');
    expect(text).toContain('2 clip(s)');
    expect(text).toContain('4.3 s of video');
    expect(text).toMatch(/estimate: +~\$0\.\d\d/);
    expect(text).toContain('worst case');
    expect(text).toContain('$0.16 metered this billing cycle of the US$30 cap');
    expect(text).not.toContain('WARNING');
  });

  it('tells the operator to check billing by hand when it could not be read', () => {
    const text = formatSpendPreview('s', estimateSpend([1]), { error: 'Token missing' }).join('\n');
    expect(text).toContain('could not read Modal billing (Token missing)');
    expect(text).toContain('uv run --project tracker modal billing summary');
  });

  it('warns when this run could reach the monthly cap', () => {
    expect(formatSpendPreview('s', estimateSpend([1, 1]), { meteredUsd: 29.9 }).join('\n')).toContain('WARNING');
  });

  it('says why clip lengths are unknown', () => {
    expect(formatSpendPreview('s', estimateSpend([undefined]), { meteredUsd: 0 }, 'boom').join('\n')).toContain('could not read clip lengths (boom)');
  });
});

describe('resultOf / resultDifferences', () => {
  const analysis = { ...result(), features: ['not stored'] };

  it('keeps exactly what the review shows and apply re-checks, as plain JSON', () => {
    expect(resultOf(analysis as never)).toEqual(result());
  });

  it('finds no difference between a result and its own re-analysis', () => {
    expect(resultDifferences(result(), resultOf(analysis as never))).toEqual([]);
  });

  it('names every moved phase, side flip and changed metric', () => {
    const recomputed = result({ phases: { ready: 19, contact: 48 }, side: 'left', metrics: { elbowAngleAtContact: { phase: 'contact', value: 113 } } });
    expect(resultDifferences(result(), recomputed)).toEqual(['phase contact 47->48', 'side right->left', 'metric elbowAngleAtContact 112.10->113.00']);
  });

  it('names a changed fps or canonical yaw, which apply writes to the row', () => {
    const base = result();
    expect(resultDifferences(base, { ...base, fps: base.fps + 1 })).toEqual([`fps ${base.fps}->${base.fps + 1}`]);
    expect(resultDifferences(base, { ...base, canonicalYawDegrees: base.canonicalYawDegrees + 0.5 }))
      .toEqual([`canonicalYawDegrees ${base.canonicalYawDegrees}->${base.canonicalYawDegrees + 0.5}`]);
  });

  it('treats a non-finite metric that went through JSON as unchanged when both sides agree', () => {
    const withNull = result({ metrics: { lag: { phase: 'contact', value: null } } });
    expect(resultDifferences(withNull, resultOf({ ...withNull, metrics: { lag: { phase: 'contact', value: Number.NaN } } } as never))).toEqual([]);
  });
});

describe('compareWithPrevious', () => {
  it('reports moved phases, a side change and changed metrics against the stored row', () => {
    const changes = compareWithPrevious(result(), { extractionId: 'e', extractionSource: 'ios_ondevice', trackerVersion: null, phases: { ready: 19, contact: 45 }, side: 'left', metrics: {} });
    expect(changes).toEqual({ phases: ['contact 45->47'], side: 'left->right', metrics: ['+elbowAngleAtContact'] });
  });

  it('treats a clip with no stored row as entirely new', () => {
    expect(compareWithPrevious(result(), null)).toEqual({ phases: ['ready', 'contact'], side: 'none->right', metrics: ['+elbowAngleAtContact'] });
  });
});

describe('formatClipEntry', () => {
  it('shows phases, side, laterality confidence and every change, not phases only', () => {
    const text = formatClipEntry({
      clipId: 'c', label: 'forehand-a8749840ad', status: 'ok', tracksPath: 'p', trackerVersion: '1.0.0', gpuSeconds: 51, wallSeconds: 58, clipSeconds: 2.6,
      result: result(), previous: { extractionId: 'e', extractionSource: 'ios_ondevice', trackerVersion: null, phases: { ready: 19, contact: 45 }, side: 'right', metrics: {} },
      changes: { phases: ['contact 45->47'], side: null, metrics: ['+elbowAngleAtContact'] },
    }).join('\n');
    expect(text).toContain('forehand-a8749840ad');
    expect(text).toContain('ready 19, contact 47');
    expect(text).toContain('right, laterality confident (both limbs, margin 0.42)');
    expect(text).toContain('contact 45->47');
    expect(text).toContain('side unchanged');
    expect(text).toContain('+elbowAngleAtContact');
    expect(text).toContain('1.0.0');
  });

  it('flags a clip whose laterality is not confident', () => {
    const text = formatClipEntry({
      clipId: 'c', label: 'l', status: 'ok', tracksPath: 'p', trackerVersion: '1', gpuSeconds: 1, wallSeconds: 1, clipSeconds: 1,
      result: result({ lateralityConfident: false, lateralityMargin: { basis: 'no_evidence' } }), previous: null, changes: { phases: [], side: null, metrics: [] },
    }).join('\n');
    expect(text).toContain('laterality NOT confident (no evidence)');
  });

  it('prints a failed clip with its reason', () => {
    expect(formatClipEntry({ clipId: 'c', label: 'bad-clip', status: 'failed', error: 'error: tracking call failed (JobFailed)' }))
      .toEqual(['bad-clip: FAILED - error: tracking call failed (JobFailed)']);
  });
});

describe('parseRunReport', () => {
  const report: RunReport = {
    format: 1, skill: 'tennis-forehand', runId: 'run-1', createdAt: 't', finishedAt: 't', interrupted: false,
    clips: [{ clipId: 'c', label: 'l', status: 'ok', tracksPath: 'tennis-forehand/reference-runs/run-1/c.tracks.json.gz', trackerVersion: '1.0.0', gpuSeconds: 5, wallSeconds: 6, clipSeconds: 1, result: result(), previous: null, changes: { phases: [], side: null, metrics: [] } }],
  };

  it('accepts the report it was written as', () => {
    expect(parseRunReport(JSON.parse(JSON.stringify(report)), { skill: 'tennis-forehand', runId: 'run-1' })).toEqual(report);
  });

  it.each([
    ['another skill', { ...report, skill: 'golf-iron-swing' }, /golf-iron-swing/],
    ['another run', { ...report, runId: 'run-2' }, /run-2/],
    ['an unknown format', { ...report, format: 2 }, /format/],
    ['a clip without a result', { ...report, clips: [{ ...report.clips[0], result: undefined }] }, /clip 0/],
    ['a clip with no tracker version', { ...report, clips: [{ ...report.clips[0], trackerVersion: '' }] }, /clip 0/],
  ])('refuses %s', (_case, raw, message) => {
    expect(() => parseRunReport(raw, { skill: 'tennis-forehand', runId: 'run-1' })).toThrow(message);
  });
});

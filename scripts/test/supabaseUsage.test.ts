import { describe, expect, it } from 'vitest';
import { BUDGETS, buildSnapshot, evaluateUsage, type UsageSnapshot } from '../supabaseUsage';

const MB = 1024 * 1024;

function snapshot(overrides: Partial<UsageSnapshot> = {}): UsageSnapshot {
  return {
    databaseBytes: 92 * MB, poseExtractionsBytes: 72 * MB, storageBytes: 93 * MB,
    storageByBucket: { 'rendered-frames': { objects: 141, bytes: 30 * MB } },
    unreachableStills: 0, unreachableStillBytes: 0, orphanVideoBytes: 0, staleReferenceStills: 0, attemptVideoBytes: 0, cronRunDetailRows: 8_721, queueArchiveRows: 62,
    authUsers: 28, authUsersWithoutAttempts: 19, recentAttemptLandmarkBytes: 220 * 1024, recentAttemptLandmarkDecimals: 4, recentAttemptStillBytes: 950 * 1024, recentAttempts: 5,
    ...overrides,
  };
}

describe('evaluateUsage', () => {
  it('passes a healthy project', () => {
    expect(evaluateUsage(snapshot()).every((finding) => finding.ok)).toBe(true);
  });

  // Each of these is a leak that actually happened (docs/DEPLOYMENT.md § Cost and growth).
  it.each([
    ['unreachable stills (289)', { unreachableStills: 289, unreachableStillBytes: 384 * MB }],
    ['videos with no clip row', { orphanVideoBytes: 2 * MB }],
    ['stale reference stills (render-frames)', { staleReferenceStills: 4 }],
    ['cron run log rows', { cronRunDetailRows: 36_105 }],
    ['attempt videos in storage', { attemptVideoBytes: 178 * MB }],
    ['storage size', { storageBytes: 800 * MB }],
    ['database size', { databaseBytes: 400 * MB }],
    ['landmark decimals stored (newest 5)', { recentAttemptLandmarkDecimals: 17 }],
  ] as const)('flags %s', (check, overrides) => {
    const over = evaluateUsage(snapshot(overrides)).filter((finding) => !finding.ok);
    expect(over.map((finding) => finding.check)).toEqual([check]);
  });

  it('skips the landmark check when there are no attempts yet', () => {
    const checks = evaluateUsage(snapshot({ recentAttemptLandmarkBytes: null, recentAttemptLandmarkDecimals: null, recentAttemptStillBytes: null, recentAttempts: 0 })).map((finding) => finding.check);
    expect(checks.some((check) => check.startsWith('landmark'))).toBe(false);
  });

  // A long clip stores more bytes without storing more precision; only the
  // precision shows that a write path skipped quantizeLandmarks.
  it('passes a big but correctly rounded attempt', () => {
    expect(evaluateUsage(snapshot({ recentAttemptLandmarkBytes: 900 * 1024, recentAttemptLandmarkDecimals: 4 })).every((finding) => finding.ok)).toBe(true);
  });

  it('keeps budgets under the free-plan quotas', () => {
    expect(BUDGETS.databaseBytes).toBeLessThan(500 * MB);
    expect(BUDGETS.storageBytes).toBeLessThan(1024 * MB);
  });
});

describe('buildSnapshot', () => {
  it('coerces bigint strings, totals storage, and counts dead objects', () => {
    const snapshot = buildSnapshot({
      databaseBytes: '96460335' as never, poseExtractionsBytes: 75_700_000,
      storageByBucket: { 'rendered-frames': { objects: 141, bytes: 31_000_000 }, 'video-clips': { objects: 24, bytes: '66000000' as never } },
      attemptVideoBytes: 0, cronRunDetailRows: 8721, queueArchiveRows: 62, authUsers: 28, authUsersWithoutAttempts: 19,
      recentAttemptLandmarkBytes: null, recentAttemptLandmarkDecimals: null, recentAttemptStillBytes: null, recentAttempts: 0,
    }, { stills: [{ name: 'a.jpg', bytes: 100 }, { name: 'b.jpg', bytes: 50 }], videos: [], bytes: 150 });
    expect(snapshot.databaseBytes).toBe(96_460_335);
    expect(snapshot.storageBytes).toBe(97_000_000);
    expect(snapshot).toMatchObject({ unreachableStills: 2, unreachableStillBytes: 150, orphanVideoBytes: 0, recentAttemptLandmarkDecimals: null });
  });
});

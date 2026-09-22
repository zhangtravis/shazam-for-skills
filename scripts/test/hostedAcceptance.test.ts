/**
 * Unit tests for hostedAcceptance.ts's pure helpers. The live run itself is
 * not tested here on purpose - it mutates a real project and spends a real
 * Anthropic call (same reasoning as rlsIsolation.test.ts). What is worth
 * testing without a network is the verdict logic, because a helper that
 * wrongly reports "isolated" would turn a real leak into a green run.
 */
import { describe, expect, it } from 'vitest';

import { comparisonImages, check, denied, historyIds, isTerminalStatus, report } from '../hostedAcceptance.js';

describe('denied', () => {
  it('accepts every denial the routes can legitimately return', () => {
    expect([401, 403, 404].map(denied)).toEqual([true, true, true]);
  });

  it('treats a successful cross-account read as a leak', () => {
    expect(denied(200)).toBe(false);
    expect(denied(201)).toBe(false);
  });

  it('does not count a server error as isolation', () => {
    // A 500 means the check never actually proved anything.
    expect(denied(500)).toBe(false);
  });
});

describe('isTerminalStatus', () => {
  it('stops polling on every terminal status', () => {
    expect(['complete', 'invalid', 'error'].map(isTerminalStatus)).toEqual([true, true, true]);
  });

  it('keeps polling while work is in flight', () => {
    expect(['pending', 'processing', 'analyzing'].map(isTerminalStatus)).toEqual([false, false, false]);
    expect(isTerminalStatus(null)).toBe(false);
  });
});

describe('historyIds', () => {
  it('reads attempt ids out of the bare array the route returns', () => {
    expect(historyIds([{ attemptId: 'a' }, { attemptId: 'b' }])).toEqual(['a', 'b']);
    expect(historyIds([])).toEqual([]);
  });

  it('throws rather than reporting an error body as an empty history', () => {
    expect(() => historyIds({ error: 'unauthorized' })).toThrow(/not an array/);
  });
});

describe('report', () => {
  it('exits zero only when every check passed', () => {
    const passing = report([check('a', true, 'ok'), check('b', true, 'ok')]);
    expect(passing.exitCode).toBe(0);
    expect(passing.text).toContain('2/2 checks passed');
  });

  it('exits non-zero and names the failure', () => {
    const failing = report([check('a', true, 'ok'), check('b', false, '200')]);
    expect(failing.exitCode).toBe(1);
    expect(failing.text).toContain('FAIL b: 200');
    expect(failing.text).toContain('1/2 checks passed');
  });

  it('fails an empty run rather than reporting a vacuous pass', () => {
    // An empty check list means the run aborted before proving anything.
    expect(report([]).exitCode).toBe(1);
    expect(report([]).text).toContain('0/0 checks passed');
  });
});

describe('comparisonImages', () => {
  const valid = { frames: { setup: [[0.5, 0.5]] }, visibility: { setup: [1] }, cleanStillUrls: { setup: 'https://example.com/clean.jpg' } };
  it('requires clean media and matching confidence for every phase', () => {
    expect(comparisonImages(valid)).toEqual(['https://example.com/clean.jpg']);
    expect(comparisonImages({ ...valid, visibility: { setup: [] } })).toEqual([]);
    expect(comparisonImages({ ...valid, cleanStillUrls: { setup: null } })).toEqual([]);
  });
  it('rejects empty or legacy responses', () => {
    expect(comparisonImages(null)).toEqual([]);
    expect(comparisonImages({ frames: valid.frames })).toEqual([]);
    expect(comparisonImages({ frames: {} })).toEqual([]);
  });
});

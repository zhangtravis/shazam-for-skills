import { describe, expect, it } from 'vitest';

import { formatRunSummary, runExitCode } from '../runReport';

const RENDER_LABELS = { verb: 'Rendered', noun: 'extraction' };

describe('runExitCode', () => {
  it('succeeds when every item completed', () => {
    expect(runExitCode({ completed: 11, skipped: 0 })).toBe(0);
  });

  // The regression this whole module exists for: 11 of 11 clips skipped,
  // zero stills uploaded, and the script still exited 0.
  it('fails when nothing completed and something was skipped', () => {
    expect(runExitCode({ completed: 0, skipped: 11 })).toBe(1);
  });

  it('fails on a single skipped item when that was the only item', () => {
    expect(runExitCode({ completed: 0, skipped: 1 })).toBe(1);
  });

  // Deliberate: one skill's clips present locally and another's absent is a
  // legitimate working state, not a run to fail.
  it('succeeds on a partial run', () => {
    expect(runExitCode({ completed: 10, skipped: 1 })).toBe(0);
    expect(runExitCode({ completed: 1, skipped: 10 })).toBe(0);
  });

  it('succeeds on an empty work list - nothing to do is not a failure', () => {
    expect(runExitCode({ completed: 0, skipped: 0 })).toBe(0);
  });
});

describe('formatRunSummary', () => {
  it('names both numbers on a clean run', () => {
    expect(formatRunSummary({ completed: 11, skipped: 0 }, RENDER_LABELS)).toBe(
      'Rendered 11 extraction(s), skipped 0.',
    );
  });

  it('names both numbers on a partial run, with no failure clause', () => {
    const line = formatRunSummary({ completed: 10, skipped: 1 }, RENDER_LABELS);
    expect(line).toBe('Rendered 10 extraction(s), skipped 1.');
    expect(line).not.toContain('FAILED');
  });

  it('says FAILED in words when nothing completed', () => {
    expect(formatRunSummary({ completed: 0, skipped: 11 }, RENDER_LABELS)).toBe(
      'Rendered 0 extraction(s), skipped 11. FAILED - nothing was rendered.',
    );
  });

  it('never reads like success when the exit code is non-zero', () => {
    const tally = { completed: 0, skipped: 3 };
    expect(runExitCode(tally)).toBe(1);
    expect(formatRunSummary(tally, { verb: 'Downloaded', noun: 'clip' })).toBe(
      'Downloaded 0 clip(s), skipped 3. FAILED - nothing was downloaded.',
    );
  });

  it('carries the caller-supplied vocabulary through', () => {
    expect(formatRunSummary({ completed: 5, skipped: 0 }, { verb: 'Downloaded', noun: 'clip' })).toBe(
      'Downloaded 5 clip(s), skipped 0.',
    );
  });
});

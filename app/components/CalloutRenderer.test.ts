import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../lib/renderCallout', () => ({ renderCallout: vi.fn() }));
vi.mock('../lib/pendingStills', () => ({
  listPendingAttemptIds: vi.fn(),
  readPendingStills: vi.fn(),
  clearPendingStills: vi.fn(),
}));
vi.mock('../lib/api', () => ({ getAttempt: vi.fn() }));

import { getAttempt } from '../lib/api';
import { clearPendingStills, readPendingStills } from '../lib/pendingStills';
import { renderCallout } from '../lib/renderCallout';
import { latchAttemptId, resolvePending, STALE_AFTER_MS } from './CalloutRenderer';

const NOW = 1_757_000_000_000;
const COACH = { source: 'claude' as const, perPhaseFeedback: {}, overallFeedback: 'ok', drillNames: [], progressNote: null };

function attempt(status: string, coachOutput: unknown = COACH) {
  return { attemptId: 'a1', status, coachOutput } as never;
}

describe('resolvePending', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(readPendingStills).mockReturnValue({ skill: 's', extractionId: 'e', side: 'right', createdAt: NOW, phases: {} } as never);
  });

  it('renders and clears a completed attempt', async () => {
    vi.mocked(getAttempt).mockResolvedValue(attempt('complete'));
    await resolvePending('a1', NOW);
    expect(renderCallout).toHaveBeenCalledWith('a1', COACH);
  });

  it('clears an invalid attempt without rendering - there is no coaching to draw', async () => {
    vi.mocked(getAttempt).mockResolvedValue(attempt('invalid', null));
    await resolvePending('a1', NOW);
    expect(renderCallout).not.toHaveBeenCalled();
    expect(clearPendingStills).toHaveBeenCalledWith('a1');
  });

  it('clears an errored attempt without rendering', async () => {
    vi.mocked(getAttempt).mockResolvedValue(attempt('error', null));
    await resolvePending('a1', NOW);
    expect(renderCallout).not.toHaveBeenCalled();
    expect(clearPendingStills).toHaveBeenCalledWith('a1');
  });

  it('leaves a still-processing attempt alone for the live watcher', async () => {
    vi.mocked(getAttempt).mockResolvedValue(attempt('analyzing', null));
    await resolvePending('a1', NOW);
    expect(renderCallout).not.toHaveBeenCalled();
    expect(clearPendingStills).not.toHaveBeenCalled();
  });

  it('leaves a complete-but-uncoached attempt alone rather than clearing its inputs', async () => {
    vi.mocked(getAttempt).mockResolvedValue(attempt('complete', null));
    await resolvePending('a1', NOW);
    expect(renderCallout).not.toHaveBeenCalled();
    expect(clearPendingStills).not.toHaveBeenCalled();
  });

  it('sweeps an unreachable attempt once it is older than the stale window', async () => {
    vi.mocked(getAttempt).mockRejectedValue(new Error('404'));
    vi.mocked(readPendingStills).mockReturnValue({ createdAt: NOW - STALE_AFTER_MS - 1 } as never);
    await resolvePending('a1', NOW);
    expect(clearPendingStills).toHaveBeenCalledWith('a1');
  });

  it('keeps an unreachable but RECENT attempt - offline is not the same as gone', async () => {
    vi.mocked(getAttempt).mockRejectedValue(new Error('network'));
    vi.mocked(readPendingStills).mockReturnValue({ createdAt: NOW - 1000 } as never);
    await resolvePending('a1', NOW);
    expect(clearPendingStills).not.toHaveBeenCalled();
  });
});

// I1 regression guard: this is the pure decision behind CalloutRenderer's
// ref latch. Without it, useGlobalSearchParams going back to null on a
// back-navigation (the component itself has no exported/testable surface
// for that half - React Native rendering has no test harness in this repo,
// deliberately) would stop the live watcher for an attempt that is still
// mid-coaching, which is the exact case this exists to survive.
describe('latchAttemptId', () => {
  it('adopts a newly-submitted id even while a previous one is latched', () => {
    expect(latchAttemptId('attempt-2', 'attempt-1')).toBe('attempt-2');
  });

  it('keeps the previously-latched id once the prop goes null - the back-navigation case', () => {
    expect(latchAttemptId(null, 'attempt-1')).toBe('attempt-1');
  });

  it('stays null when nothing has ever been submitted', () => {
    expect(latchAttemptId(null, null)).toBeNull();
  });
});

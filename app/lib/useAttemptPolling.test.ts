// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const getAttempt = vi.hoisted(() => vi.fn());
vi.mock('./api', () => ({ getAttempt }));

import { useAttemptPolling } from './useAttemptPolling';

const attempt = (status: string) => ({ attemptId: 'a1', status });

describe('useAttemptPolling', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    getAttempt.mockReset();
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  // session.tsx and CalloutRenderer watch the same just-submitted attempt;
  // each poll is an edge-function invocation plus a dozen Supabase reads.
  it('shares one poll loop between every watcher of the same attempt', async () => {
    getAttempt.mockResolvedValue(attempt('analyzing'));
    const first = renderHook(() => useAttemptPolling('a1'));
    const second = renderHook(() => useAttemptPolling('a1'));
    await act(() => vi.advanceTimersByTimeAsync(0));

    expect(getAttempt).toHaveBeenCalledTimes(1);
    expect(first.result.current.attempt).toEqual(attempt('analyzing'));
    expect(second.result.current.attempt).toEqual(attempt('analyzing'));

    await act(() => vi.advanceTimersByTimeAsync(2000));
    expect(getAttempt).toHaveBeenCalledTimes(2);
  });

  it('stops at a terminal status', async () => {
    getAttempt.mockResolvedValueOnce(attempt('analyzing')).mockResolvedValue(attempt('complete'));
    const { result } = renderHook(() => useAttemptPolling('a1'));
    await act(() => vi.advanceTimersByTimeAsync(2000));
    expect(result.current.attempt?.status).toBe('complete');

    await act(() => vi.advanceTimersByTimeAsync(10_000));
    expect(getAttempt).toHaveBeenCalledTimes(2);
  });

  it('keeps polling through an error, keeping the last good attempt', async () => {
    getAttempt.mockResolvedValueOnce(attempt('analyzing')).mockRejectedValueOnce(new Error('offline')).mockResolvedValue(attempt('complete'));
    const { result } = renderHook(() => useAttemptPolling('a1'));
    await act(() => vi.advanceTimersByTimeAsync(2000));
    expect(result.current).toEqual({ attempt: attempt('analyzing'), error: 'offline' });

    await act(() => vi.advanceTimersByTimeAsync(2000));
    expect(result.current).toEqual({ attempt: attempt('complete'), error: null });
  });

  it('keeps polling while any watcher remains, and stops when the last one leaves', async () => {
    getAttempt.mockResolvedValue(attempt('analyzing'));
    const first = renderHook(() => useAttemptPolling('a1'));
    const second = renderHook(() => useAttemptPolling('a1'));
    await act(() => vi.advanceTimersByTimeAsync(0));

    first.unmount();
    await act(() => vi.advanceTimersByTimeAsync(2000));
    expect(getAttempt).toHaveBeenCalledTimes(2);

    second.unmount();
    await act(() => vi.advanceTimersByTimeAsync(10_000));
    expect(getAttempt).toHaveBeenCalledTimes(2);
  });

  it('gives a late watcher the latest attempt without another request', async () => {
    getAttempt.mockResolvedValue(attempt('complete'));
    renderHook(() => useAttemptPolling('a1'));
    await act(() => vi.advanceTimersByTimeAsync(0));

    const late = renderHook(() => useAttemptPolling('a1'));
    expect(late.result.current.attempt).toEqual(attempt('complete'));
    expect(getAttempt).toHaveBeenCalledTimes(1);
  });

  it('does nothing without an attempt id', async () => {
    const { result } = renderHook(() => useAttemptPolling(null));
    await act(() => vi.advanceTimersByTimeAsync(5000));
    expect(getAttempt).not.toHaveBeenCalled();
    expect(result.current).toEqual({ attempt: null, error: null });
  });
});

import { describe, expect, it, vi } from 'vitest';
import type { QueueStore } from 'supabase-client';
import { runQueueLoop } from '../src/queueLoop';

/** runQueueLoop never returns (Promise<never>), and - now that a read()
 * failure retries instead of propagating, see queueLoop.ts's own comment -
 * it never rejects either. Every test here starts it unawaited (awaiting it
 * would hang the test forever) and polls with `vi.waitFor` for the
 * assertion to become true, rather than waiting on the loop's own promise
 * to settle. `.catch(() => {})` just silences an unhandled-rejection
 * warning for the rare path that still can reject (a handler-less crash);
 * it isn't asserted on. A tiny `emptyQueueSleepMs` (1) keeps the empty-queue
 * and retry backoff from slowing these down. */

function queueMessage(msgId: number, message: unknown) {
  return { msgId, message, readCount: 1, enqueuedAt: '2026-08-02T00:00:00Z' };
}

describe('runQueueLoop', () => {
  it('calls the handler with the message payload and archives on success', async () => {
    const read = vi.fn().mockResolvedValueOnce(queueMessage(7, { hello: 'world' })).mockResolvedValue(null);
    const archive = vi.fn(async () => {});
    const store = { read, archive } as unknown as QueueStore;
    const handler = vi.fn(async () => {});

    runQueueLoop(store, 'q', 30, handler, 1).catch(() => {});

    await vi.waitFor(() => expect(archive).toHaveBeenCalledWith('q', 7));
    expect(handler).toHaveBeenCalledWith({ hello: 'world' });
  });

  it('still archives when the handler throws - a failed message must not block the queue', async () => {
    const read = vi.fn().mockResolvedValueOnce(queueMessage(3, {})).mockResolvedValue(null);
    const archive = vi.fn(async () => {});
    const store = { read, archive } as unknown as QueueStore;
    const handler = vi.fn(async () => {
      throw new Error('handler blew up');
    });

    runQueueLoop(store, 'q', 30, handler, 1).catch(() => {});

    await vi.waitFor(() => expect(archive).toHaveBeenCalledWith('q', 3));
  });

  it('does not call the handler or archive on an empty read', async () => {
    const read = vi.fn().mockResolvedValue(null);
    const archive = vi.fn(async () => {});
    const store = { read, archive } as unknown as QueueStore;
    const handler = vi.fn(async () => {});

    runQueueLoop(store, 'q', 30, handler, 1).catch(() => {});

    await vi.waitFor(() => expect(read).toHaveBeenCalled());
    await vi.waitFor(() => expect(read.mock.calls.length).toBeGreaterThanOrEqual(3));
    expect(handler).not.toHaveBeenCalled();
    expect(archive).not.toHaveBeenCalled();
  });

  it('backs off while the queue stays empty, and polls quickly again after a message', async () => {
    vi.useFakeTimers();
    try {
      const readAt: number[] = [];
      const read = vi.fn(async () => { readAt.push(Date.now()); return null; });
      const store = { read, archive: vi.fn(async () => {}) } as unknown as QueueStore;
      const start = Date.now();
      runQueueLoop(store, 'q', 30, vi.fn(async () => {}), 100).catch(() => {});

      await vi.advanceTimersByTimeAsync(3200);
      // Doubling from the base sleep, capped at 8x - not a read every 100ms.
      expect(readAt.map((t) => t - start)).toEqual([0, 100, 300, 700, 1500, 2300, 3100]);

      read.mockImplementationOnce(async () => { readAt.push(Date.now()); return queueMessage(1, {}) as never; });
      await vi.advanceTimersByTimeAsync(1000);
      const messageRead = readAt.findIndex((t) => t - start === 3900);
      expect(readAt[messageRead + 2]! - readAt[messageRead + 1]!).toBe(100);
    } finally {
      vi.useRealTimers();
    }
  });

  it('retries after a transient read failure instead of dying - confirmed live: a fetch blip during Supabase polling used to kill the whole worker process', async () => {
    const read = vi
      .fn()
      .mockRejectedValueOnce(new Error('fetch failed'))
      .mockRejectedValueOnce(new Error('fetch failed'))
      .mockResolvedValueOnce(queueMessage(9, { ok: true }))
      .mockResolvedValue(null);
    const archive = vi.fn(async () => {});
    const store = { read, archive } as unknown as QueueStore;
    const handler = vi.fn(async () => {});

    runQueueLoop(store, 'q', 30, handler, 1).catch(() => {});

    await vi.waitFor(() => expect(archive).toHaveBeenCalledWith('q', 9));
    expect(handler).toHaveBeenCalledWith({ ok: true });
  });
});

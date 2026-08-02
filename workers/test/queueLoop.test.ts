import { describe, expect, it, vi } from 'vitest';
import type { QueueStore } from 'supabase-client';
import { runQueueLoop } from '../src/queueLoop';

/** runQueueLoop never returns (Promise<never>) - every test here races it
 * against a controlled number of read() calls, then stops by having read()
 * reject once its call budget is exhausted (loop's catch-free `for(;;)`
 * would otherwise spin forever in a test). */
function makeQueueThatStopsAfter(messages: Array<{ msgId: number; message: unknown; readCount: number; enqueuedAt: string } | null>) {
  let i = 0;
  const read = vi.fn(async () => {
    if (i >= messages.length) throw new Error('__test_stop__');
    return messages[i++];
  });
  const archive = vi.fn(async () => {});
  return { store: { read, archive } as unknown as QueueStore, read, archive };
}

describe('runQueueLoop', () => {
  it('calls the handler with the message payload and archives on success', async () => {
    const { store, archive } = makeQueueThatStopsAfter([
      { msgId: 7, message: { hello: 'world' }, readCount: 1, enqueuedAt: '2026-08-02T00:00:00Z' },
    ]);
    const handler = vi.fn(async () => {});

    await expect(runQueueLoop(store, 'q', 30, handler)).rejects.toThrow('__test_stop__');

    expect(handler).toHaveBeenCalledWith({ hello: 'world' });
    expect(archive).toHaveBeenCalledWith('q', 7);
  });

  it('still archives when the handler throws - a failed message must not block the queue', async () => {
    const { store, archive } = makeQueueThatStopsAfter([{ msgId: 3, message: {}, readCount: 1, enqueuedAt: '2026-08-02T00:00:00Z' }]);
    const handler = vi.fn(async () => {
      throw new Error('handler blew up');
    });

    await expect(runQueueLoop(store, 'q', 30, handler)).rejects.toThrow('__test_stop__');

    expect(archive).toHaveBeenCalledWith('q', 3);
  });

  it('does not call the handler or archive on an empty read', async () => {
    const { store, archive } = makeQueueThatStopsAfter([null]);
    const handler = vi.fn(async () => {});

    await expect(runQueueLoop(store, 'q', 30, handler, 1)).rejects.toThrow('__test_stop__');

    expect(handler).not.toHaveBeenCalled();
    expect(archive).not.toHaveBeenCalled();
  });
});

/**
 * QueueStore talks to pgmq through wrapper functions in `public`, not through
 * the `pgmq_public` schema Supabase's Queues integration creates.
 *
 * This is not a style preference. `pgmq_public` is only reachable over
 * PostgREST when a project-level dashboard toggle ("Expose Queues via
 * PostgREST") is on, and that toggle is invisible to every test in this repo:
 * the hosted worker deployed cleanly, accepted every wake-up with a 202, and
 * silently failed to read a single job, because PostgREST answered PGRST106
 * "Invalid schema: pgmq_public" inside a background task. The enqueue side
 * never noticed - it runs as SQL inside submit_extraction_and_enqueue.
 *
 * Asserting the schema each call goes through is therefore the point of these
 * tests, not an implementation detail.
 */
import { describe, expect, it, vi } from 'vitest';

import { QueueStore } from '../src/QueueStore';

function fixture(data: unknown) {
  const rpc = vi.fn(async () => ({ data, error: null as { message: string } | null }));
  const schema = vi.fn(() => ({ rpc }));
  const queue = new QueueStore({ url: 'https://example.supabase.co', serviceKey: 'test' });
  (queue as never as { client: unknown }).client = { rpc, schema };
  return { queue, rpc, schema };
}

describe('QueueStore transport', () => {
  it('sends through the public wrapper, never the pgmq_public schema', async () => {
    const { queue, rpc, schema } = fixture([7]);
    expect(await queue.send('evaluate_jobs', { clipId: 'c1' })).toBe(7);
    expect(schema).not.toHaveBeenCalled();
    expect(rpc).toHaveBeenCalledWith('queue_send', { queue_name: 'evaluate_jobs', message: { clipId: 'c1' } });
  });

  it('reads through the public wrapper and maps one message', async () => {
    const { queue, rpc, schema } = fixture([
      { msg_id: 12, read_ct: 1, enqueued_at: '2026-09-11T03:00:00Z', message: { clipId: 'c1' } },
    ]);
    expect(await queue.read('evaluate_jobs', 120)).toEqual({
      msgId: 12,
      readCount: 1,
      enqueuedAt: '2026-09-11T03:00:00Z',
      message: { clipId: 'c1' },
    });
    expect(schema).not.toHaveBeenCalled();
    expect(rpc).toHaveBeenCalledWith('queue_read', { queue_name: 'evaluate_jobs', visibility_seconds: 120 });
  });

  it('returns null for an empty queue rather than throwing', async () => {
    const { queue } = fixture([]);
    expect(await queue.read('evaluate_jobs', 120)).toBeNull();
  });

  it('archives through the public wrapper', async () => {
    const { queue, rpc, schema } = fixture(true);
    await queue.archive('evaluate_jobs', 12);
    expect(schema).not.toHaveBeenCalled();
    expect(rpc).toHaveBeenCalledWith('queue_archive', { queue_name: 'evaluate_jobs', message_id: 12 });
  });

  it('surfaces the database error instead of treating a failed read as an empty queue', async () => {
    const { queue, rpc } = fixture(null);
    rpc.mockResolvedValue({ data: null, error: { message: 'Invalid schema: pgmq_public' } });
    await expect(queue.read('evaluate_jobs', 120)).rejects.toThrow('Invalid schema: pgmq_public');
    await expect(queue.send('evaluate_jobs', {})).rejects.toThrow('Invalid schema: pgmq_public');
    await expect(queue.archive('evaluate_jobs', 1)).rejects.toThrow('Invalid schema: pgmq_public');
  });
});

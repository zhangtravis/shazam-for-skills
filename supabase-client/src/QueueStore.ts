import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import type { SupabaseStoreConfig } from './SupabaseStore';

export interface QueueMessage<T> {
  msgId: number;
  message: T;
  readCount: number;
  enqueuedAt: string;
}

/**
 * Thin wrapper over pgmq's Supabase-hosted "Queues" feature - one method
 * per real operation this repo performs, same discipline as SupabaseStore.
 * Talks to pgmq through `public.queue_send` / `queue_read` / `queue_archive`
 * via the ordinary service-role supabase-js client, exactly like every other
 * table in this repo - no separate Postgres connection string.
 *
 * Those wrappers exist (migration 20260911034212) specifically so this class
 * does NOT depend on the dashboard's "Expose Queues via PostgREST" toggle.
 * It used to call the `pgmq_public` schema that toggle exposes, and the first
 * hosted deployment showed what that costs: the worker deployed, answered
 * every wake-up 202, and read nothing, because PostgREST replied PGRST106
 * "Invalid schema: pgmq_public" inside a background task. `public` is always
 * exposed, so the failure mode is gone rather than documented.
 *
 * Always constructed with the service-role key - workers and api/ are the
 * only callers, both server-side. There is no anon-key use case for a
 * queue, and the wrappers are revoked from anon and authenticated.
 */
export class QueueStore {
  private readonly client: SupabaseClient;

  constructor(config: SupabaseStoreConfig = {}) {
    const url = config.url ?? process.env.SUPABASE_URL;
    const key = config.serviceKey ?? process.env.SUPABASE_SECRET_KEY;
    if (!url) throw new Error('QueueStore: no url supplied and SUPABASE_URL is not set');
    if (!key) throw new Error('QueueStore: no serviceKey supplied and SUPABASE_SECRET_KEY is not set');
    this.client = createClient(url, key, {
      auth: { persistSession: false, autoRefreshToken: false },
      global: { fetch: (input, init) => fetch(input, { ...init, signal: AbortSignal.timeout(10_000) }) },
    });
  }

  /** Enqueues one message. Returns the new message's id, mostly useful for
   * logging/tracing - nothing in this repo needs to target a specific
   * message by id after sending it. */
  async send<T>(queue: string, message: T): Promise<number> {
    const { data, error } = await this.client.rpc('queue_send', { queue_name: queue, message: message as object });
    if (error) throw new Error(`QueueStore.send(${queue}): ${error.message}`);
    // queue_send returns a scalar bigint; tolerate an array in case a caller
    // is talking to an older deployment whose wrapper returned a set.
    const msgId = Array.isArray(data) ? data[0] : data;
    return Number(msgId);
  }

  /**
   * Reads up to one message, invisible to other readers for
   * `visibilityTimeoutSeconds` - a worker MUST archive() (on success) before
   * that expires, or the message becomes visible again and another read()
   * can double-process it. Returns null when the queue is empty, which is
   * the normal, expected steady state for a poll loop, not an error.
   */
  async read<T>(queue: string, visibilityTimeoutSeconds: number): Promise<QueueMessage<T> | null> {
    const { data, error } = await this.client.rpc('queue_read', { queue_name: queue, visibility_seconds: visibilityTimeoutSeconds });
    if (error) throw new Error(`QueueStore.read(${queue}): ${error.message}`);
    const rows = (data ?? []) as Array<{ msg_id: number; read_ct: number; enqueued_at: string; message: T }>;
    if (rows.length === 0) return null;
    const row = rows[0];
    return { msgId: row.msg_id, message: row.message, readCount: row.read_ct, enqueuedAt: row.enqueued_at };
  }

  /** Removes a message after successful processing - moves it to pgmq's
   * archive table (not a hard delete), so a processed job stays inspectable
   * if something downstream looks wrong later. Called after both success
   * AND a caught processing error (see workers/'s own doc comments) - the
   * point is to stop re-delivering the SAME message, not to hide failures,
   * which get recorded on video_clips.processing_error instead. */
  async archive(queue: string, msgId: number): Promise<void> {
    const { error } = await this.client.rpc('queue_archive', { queue_name: queue, message_id: msgId });
    if (error) throw new Error(`QueueStore.archive(${queue}, ${msgId}): ${error.message}`);
  }
}

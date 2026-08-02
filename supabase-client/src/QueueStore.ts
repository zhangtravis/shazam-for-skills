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
 * Talks to pgmq through the `pgmq_public` schema's RPC-friendly wrapper
 * functions via the ordinary service-role supabase-js client, exactly like
 * every other table in this repo - no separate Postgres connection string.
 *
 * REQUIRES two one-time manual steps in the Supabase dashboard before any
 * method here will work - see supabase/migrations/0006_queues.sql's header
 * comment for exactly what and why (enabling the extension alone is not
 * enough; the schema also has to be exposed to PostgREST, or every call
 * here 404s rather than erroring in an obviously-diagnosable way).
 *
 * Always constructed with the service-role key - workers and api/ are the
 * only callers, both server-side. There is no anon-key use case for a
 * queue.
 */
export class QueueStore {
  private readonly client: SupabaseClient;

  constructor(config: SupabaseStoreConfig = {}) {
    const url = config.url ?? process.env.SUPABASE_URL;
    const key = config.serviceKey ?? process.env.SUPABASE_SECRET_KEY;
    if (!url) throw new Error('QueueStore: no url supplied and SUPABASE_URL is not set');
    if (!key) throw new Error('QueueStore: no serviceKey supplied and SUPABASE_SECRET_KEY is not set');
    this.client = createClient(url, key);
  }

  /** Enqueues one message. Returns the new message's id, mostly useful for
   * logging/tracing - nothing in this repo needs to target a specific
   * message by id after sending it. */
  async send<T>(queue: string, message: T): Promise<number> {
    const { data, error } = await this.client.schema('pgmq_public').rpc('send', { queue_name: queue, message: message as object });
    if (error) throw new Error(`QueueStore.send(${queue}): ${error.message}`);
    // pgmq_public.send returns setof bigint - supabase-js hands back an array.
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
    const { data, error } = await this.client.schema('pgmq_public').rpc('read', { queue_name: queue, sleep_seconds: visibilityTimeoutSeconds, n: 1 });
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
    const { error } = await this.client.schema('pgmq_public').rpc('archive', { queue_name: queue, message_id: msgId });
    if (error) throw new Error(`QueueStore.archive(${queue}, ${msgId}): ${error.message}`);
  }
}

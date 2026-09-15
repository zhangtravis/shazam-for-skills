import type { QueueStore } from 'supabase-client';

const EMPTY_QUEUE_SLEEP_MS = 2000;
/** An idle queue backs off to this multiple of the base sleep: every empty
 * read is a billed PostgREST round trip, and a 2s loop left running on a
 * laptop made 306,589 of them (pg_stat_statements, 2026-09-14). */
const MAX_IDLE_BACKOFF = 8;

/**
 * Shared poll loop for both workers - pgmq is poll-based by design (no
 * push), so `read` returning null is the normal steady state, not an
 * error. Handles exactly one message at a time (n=1 in QueueStore.read) -
 * simplest possible correct thing at N=1 worker instance; batching is a
 * scale-up concern, not a correctness one, and isn't needed yet.
 *
 * The message is archived (not deleted - see QueueStore.archive's own doc
 * comment) in a `finally`, AFTER handler() returns or throws - a thrown
 * error still stops redelivery of the SAME message. The handler itself is
 * responsible for recording that failure somewhere queryable (each
 * worker's own doc comment covers where) before it throws; the loop's job
 * is only to keep the queue moving, not to interpret failures.
 *
 * `queue.read` itself is also guarded, separately from the handler -
 * confirmed directly, twice in one sitting: a transient `fetch failed`
 * talking to Supabase (a network blip, not a code bug) used to propagate
 * straight out of this function and kill the whole worker process, which
 * needed a manual restart and silently stopped the queue moving until then.
 * A read failure isn't a message failure - there's no message yet - so it
 * gets the same backoff-and-retry treatment as an empty queue, not the
 * archive-and-move-on treatment a handler failure gets.
 */
export async function runQueueLoop<T>(
  queue: QueueStore,
  queueName: string,
  visibilityTimeoutSeconds: number,
  handler: (message: T) => Promise<void>,
  emptyQueueSleepMs: number = EMPTY_QUEUE_SLEEP_MS,
): Promise<never> {
  console.log(`[${queueName}] polling...`);
  let idleSleepMs = emptyQueueSleepMs;
  const sleepIdle = async () => {
    await new Promise((resolve) => setTimeout(resolve, idleSleepMs));
    idleSleepMs = Math.min(idleSleepMs * 2, emptyQueueSleepMs * MAX_IDLE_BACKOFF);
  };
  for (;;) {
    let message;
    try {
      message = await queue.read<T>(queueName, visibilityTimeoutSeconds);
    } catch (err) {
      console.error(`[${queueName}] read failed, retrying:`, err);
      await sleepIdle();
      continue;
    }
    if (!message) {
      await sleepIdle();
      continue;
    }
    idleSleepMs = emptyQueueSleepMs;
    console.log(`[${queueName}] msg ${message.msgId} (read #${message.readCount}):`, message.message);
    try {
      await handler(message.message);
    } catch (err) {
      console.error(`[${queueName}] msg ${message.msgId} failed:`, err);
    } finally {
      await queue.archive(queueName, message.msgId);
    }
  }
}

import type { QueueStore } from 'supabase-client';

const EMPTY_QUEUE_SLEEP_MS = 2000;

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
 */
export async function runQueueLoop<T>(
  queue: QueueStore,
  queueName: string,
  visibilityTimeoutSeconds: number,
  handler: (message: T) => Promise<void>,
  emptyQueueSleepMs: number = EMPTY_QUEUE_SLEEP_MS,
): Promise<never> {
  console.log(`[${queueName}] polling...`);
  for (;;) {
    const message = await queue.read<T>(queueName, visibilityTimeoutSeconds);
    if (!message) {
      await new Promise((resolve) => setTimeout(resolve, emptyQueueSleepMs));
      continue;
    }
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

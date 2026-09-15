import { useEffect, useState } from 'react';
import { getAttempt, type AttemptView } from './api';

const POLL_INTERVAL_MS = 2000;
const TERMINAL_STATUSES = new Set(['complete', 'invalid', 'error']);

interface Snapshot {
  attempt: AttemptView | null;
  error: string | null;
}

interface Poller extends Snapshot {
  listeners: Set<(snapshot: Snapshot) => void>;
  timeout: ReturnType<typeof setTimeout> | null;
}

/**
 * One poll loop per attempt id, however many components watch it.
 *
 * session.tsx and the root-mounted CalloutRenderer both watch the attempt
 * just submitted, and used to run a loop each - two GET /v1/attempts/:id every
 * 2s for the whole ~15s coaching window, each one an edge-function invocation
 * plus a dozen database and storage reads. They now share one.
 */
const pollers = new Map<string, Poller>();

function subscribe(attemptId: string, listener: (snapshot: Snapshot) => void): () => void {
  let poller = pollers.get(attemptId);
  if (!poller) {
    const created: Poller = { attempt: null, error: null, listeners: new Set(), timeout: null };
    pollers.set(attemptId, created);
    const publish = () => created.listeners.forEach((notify) => notify({ attempt: created.attempt, error: created.error }));
    const poll = async () => {
      try {
        created.attempt = await getAttempt(attemptId);
        created.error = null;
      } catch (err) {
        created.error = err instanceof Error ? err.message : String(err);
      }
      if (pollers.get(attemptId) !== created) return;
      publish();
      if (created.error || !TERMINAL_STATUSES.has(created.attempt?.status ?? '')) {
        created.timeout = setTimeout(poll, POLL_INTERVAL_MS);
      }
    };
    poll();
    poller = created;
  } else {
    listener({ attempt: poller.attempt, error: poller.error });
  }
  const active = poller;
  active.listeners.add(listener);
  return () => {
    active.listeners.delete(listener);
    if (active.listeners.size > 0) return;
    if (active.timeout) clearTimeout(active.timeout);
    pollers.delete(attemptId);
  };
}

/**
 * Polls GET /v1/attempts/:id every ~2s until status is terminal - the
 * interim substitute for Realtime while there's no signed-in user to scope
 * an RLS-gated subscription to (see docs/decisions/0010-*.md). Stops
 * itself once terminal; the caller doesn't need to know the difference
 * between "still polling" and "we gave up".
 */
export function useAttemptPolling(attemptId: string | null): Snapshot {
  const [snapshot, setSnapshot] = useState<Snapshot>({ attempt: null, error: null });

  useEffect(() => {
    setSnapshot({ attempt: null, error: null });
    if (!attemptId) return;
    return subscribe(attemptId, setSnapshot);
  }, [attemptId]);

  return snapshot;
}

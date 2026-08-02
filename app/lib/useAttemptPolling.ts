import { useEffect, useRef, useState } from 'react';
import { getAttempt, type AttemptView } from './api';

const POLL_INTERVAL_MS = 2000;
const TERMINAL_STATUSES = new Set(['complete', 'invalid', 'error']);

/**
 * Polls GET /v1/attempts/:id every ~2s until status is terminal - the
 * interim substitute for Realtime while there's no signed-in user to scope
 * an RLS-gated subscription to (see docs/decisions/0010-*.md). Stops
 * itself once terminal; the caller doesn't need to know the difference
 * between "still polling" and "we gave up".
 */
export function useAttemptPolling(attemptId: string | null): { attempt: AttemptView | null; error: string | null } {
  const [attempt, setAttempt] = useState<AttemptView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const timeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    setAttempt(null);
    setError(null);
    if (!attemptId) return;

    let cancelled = false;

    async function poll() {
      try {
        const result = await getAttempt(attemptId!);
        if (cancelled) return;
        setAttempt(result);
        if (!TERMINAL_STATUSES.has(result.status ?? '')) {
          timeoutRef.current = setTimeout(poll, POLL_INTERVAL_MS);
        }
      } catch (err) {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : String(err));
        timeoutRef.current = setTimeout(poll, POLL_INTERVAL_MS);
      }
    }
    poll();

    return () => {
      cancelled = true;
      if (timeoutRef.current) clearTimeout(timeoutRef.current);
    };
  }, [attemptId]);

  return { attempt, error };
}

// Owns the flaw-callout pass, and renders nothing.
//
// It lives in app/_layout.tsx rather than in session.tsx on purpose.
// useAttemptPolling's effect cleanup sets `cancelled = true` and clears its
// timeout on unmount, so anything hanging off that poll is bound to
// session.tsx being MOUNTED, not to the app being alive - and tapping back
// to record another attempt inside the ~15s coaching window is an ordinary
// thing to do. Mounted here, this survives every navigation.
//
// Two triggers, one implementation (lib/renderCallout.ts):
//   live   - the attempt just submitted, watched until it completes
//   resume - anything left pending from a previous launch, resolved once on
//            mount. This doubles as the ONLY cleanup pending-stills has,
//            which is why it decides per status rather than just deleting.
import { useEffect, useRef } from 'react';
import { getAttempt } from '../lib/api';
import { clearPendingStills, listPendingAttemptIds, readPendingStills } from '../lib/pendingStills';
import { renderCallout } from '../lib/renderCallout';
import { useAttemptPolling } from '../lib/useAttemptPolling';

/** How long a pending attempt the server will not talk about may sit before
 * it is swept. Generous on purpose: an unreachable server is far more often
 * a plane, a tunnel, or a laptop that is not running `api` than it is a
 * genuinely vanished attempt, and sweeping early destroys the inputs. */
export const STALE_AFTER_MS = 24 * 60 * 60 * 1000;

const TERMINAL_WITHOUT_COACHING = new Set(['invalid', 'error']);

/**
 * What id the live watcher should actually poll: the newly-submitted id if
 * there is one, otherwise whatever was last latched. Pure, so the fix for
 * I1 is testable without mounting the component: `useGlobalSearchParams`
 * (this component's `attemptId` prop, one level up in `_layout.tsx`) tracks
 * the CURRENTLY SELECTED route's params, not "the route that was ever
 * selected" - tapping back from /session to / makes it `null` even though
 * the attempt this component was watching is still mid-coaching. Without
 * latching, `useAttemptPolling(null)` resets and the watcher stops dead,
 * in exactly the navigation case it exists to survive. Once latched, an id
 * is held until the caller explicitly moves on (a new submission, or this
 * attempt reaching a terminal status) - never cleared just because the
 * route's params went away.
 */
export function latchAttemptId(propAttemptId: string | null, previouslyLatched: string | null): string | null {
  return propAttemptId ?? previouslyLatched;
}

/**
 * Decides what one pending attempt deserves, and acts on it.
 *
 * Exported for its own tests: this dispatch is the whole of the resume
 * behaviour AND the whole of the cleanup story, and every branch is a
 * different kind of loss if it is wrong - a wrong `clear` destroys the
 * inputs, a wrong `keep` leaks ~0.8 MB forever.
 */
export async function resolvePending(attemptId: string, now: number): Promise<void> {
  let attempt;
  try {
    attempt = await getAttempt(attemptId);
  } catch (err) {
    const pending = readPendingStills(attemptId);
    if (pending && now - pending.createdAt > STALE_AFTER_MS) {
      console.warn(`[CalloutRenderer] ${attemptId} unreachable and older than the stale window, sweeping:`, err);
      clearPendingStills(attemptId);
    }
    return;
  }

  if (attempt.status === 'complete' && attempt.coachOutput) {
    await renderCallout(attemptId, attempt.coachOutput);
    return;
  }
  // No coaching will ever arrive for these, so the inputs are dead weight.
  if (TERMINAL_WITHOUT_COACHING.has(attempt.status ?? '')) {
    clearPendingStills(attemptId);
    return;
  }
  // Still processing, or complete but not yet coached - leave it for the
  // live watcher below, or for the next launch.
}

export default function CalloutRenderer({ attemptId: propAttemptId }: { attemptId: string | null }): null {
  // I1: latch the id rather than using the prop directly. `_layout.tsx`'s
  // `useGlobalSearchParams` goes back to `null` the instant the user
  // navigates off `/session` - tapping back mid-coaching is ordinary, not an
  // edge case - and `useAttemptPolling(null)` resets on every change to its
  // argument, so passing the raw prop through would stop the live watcher
  // exactly when this component exists to keep it running. Mutating the ref
  // during render (not in an effect) is deliberate: this component is
  // already re-rendering because the prop just changed, so the latched
  // value is correct for THIS render, and because the ref only changes when
  // the prop is non-null, useAttemptPolling's dependency stays stable across
  // the null-ing navigation, so its poll loop is never torn down.
  const latchedIdRef = useRef<string | null>(null);
  latchedIdRef.current = latchAttemptId(propAttemptId, latchedIdRef.current);
  const attemptId = latchedIdRef.current;

  const { attempt } = useAttemptPolling(attemptId);
  const renderedRef = useRef<string | null>(null);

  // Live: the attempt just submitted. Guarded by a ref rather than by state
  // because polling keeps returning the same completed attempt, and
  // renderCallout is not free - it renders four images and uploads them.
  useEffect(() => {
    if (!attemptId || attempt?.status !== 'complete' || !attempt.coachOutput) return;
    if (renderedRef.current === attemptId) return;
    renderedRef.current = attemptId;
    renderCallout(attemptId, attempt.coachOutput).catch((err) =>
      // Not fatal and not retried here: the persisted inputs are still on
      // disk (renderCallout only clears them on success), so the next launch
      // picks this up. Meanwhile the base skeleton still is already correct.
      console.warn(`[CalloutRenderer] live callout render failed for ${attemptId}, deferring to the next launch:`, err),
    );
  }, [attemptId, attempt?.status, attempt?.coachOutput]);

  // Resume: once, on mount. Skips the live attempt, which the effect above owns.
  useEffect(() => {
    const now = Date.now();
    for (const pendingId of listPendingAttemptIds()) {
      if (pendingId === attemptId) continue;
      resolvePending(pendingId, now).catch((err) =>
        console.warn(`[CalloutRenderer] could not resolve pending attempt ${pendingId}:`, err),
      );
    }
    // Deliberately mount-only: this is a catch-up pass over what a PREVIOUS
    // launch left behind, not something to re-run when `attemptId` changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return null;
}

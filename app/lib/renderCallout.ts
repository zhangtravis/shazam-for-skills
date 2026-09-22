import { uploadCleanStills } from './cleanStills';
// Pass 2 of docs/PIPELINE.md §11's two-pass rendering, on device: re-draw
// each phase's still with a circle around the joint the coach flagged, and
// overwrite the base skeleton already in `rendered-frames`.
//
// ONE implementation, two callers - the live watcher and the on-launch
// resume, both in components/CalloutRenderer.tsx. Splitting them would be
// two code paths doing the same delicate thing (render, upload, and only
// THEN forget the inputs), and the rarely-exercised one would rot.
import { OVERLAY_STYLE } from 'pipeline';
import { getStillUploadUrls, type CoachOutput } from './api';
import { renderPhaseOverlays } from './overlayRender';
import { clearPendingStills, readPendingStills } from './pendingStills';
import { uploadFile } from './upload';

/**
 * Renders and uploads the flaw-callout pass for one attempt, then forgets it.
 *
 * THROWS on failure, deliberately, and leaves the persisted inputs alone
 * when it does: `clearPendingStills` is the last statement, reached only
 * after every DISPATCHED upload resolves, AND only when at least one upload
 * was dispatched in the first place. That second half matters:
 * `renderPhaseOverlays` uses `Promise.allSettled` internally and can never
 * reject, so a total render failure (every phase fails) would otherwise
 * produce `rendered = {}`, zero dispatched uploads, and an instantly-
 * resolving `Promise.all([])` - which used to run straight into
 * `clearPendingStills` despite nothing having rendered or uploaded.
 * Throwing on zero dispatched uploads is what makes the ordering below an
 * actual retry guarantee rather than a vacuous one - a failure here costs a
 * deferral (the next launch picks it up), not the callout. Clearing earlier,
 * or swallowing the error, converts a recoverable failure into a permanent
 * one, which is exactly the bug this whole persistence layer exists to
 * prevent.
 *
 * A no-op when nothing is pending: already rendered, or an attempt from
 * before this shipped.
 */
export async function renderCallout(attemptId: string, coachOutput: CoachOutput): Promise<void> {
  const pending = readPendingStills(attemptId);
  if (!pending) return;

  const { stillUploadUrls, cleanStillUploadUrls } = await getStillUploadUrls(attemptId, true);
  await uploadCleanStills(pending.phases, cleanStillUploadUrls);

  const rendered = await renderPhaseOverlays(
    attemptId,
    pending.phases,
    pending.side,
    (phase) => coachOutput.perPhaseFeedback[phase]?.priorityJoint ?? null,
    (phase) => (coachOutput.perPhaseFeedback[phase]?.severity === 'minor' ? OVERLAY_STYLE.flagMinor : undefined),
  );

  const uploads = Object.entries(rendered).flatMap(([phase, localPath]) => {
    const url = stillUploadUrls[phase];
    // A phase with no minted URL means the server's key_frames and this
    // attempt's rendered phases disagree - skip it rather than invent a
    // path. Never silent: the warning names both sides.
    // `!localPath` is defensive, not reachable in practice: `Object.entries`
    // on `rendered` (a `Partial<Record<Phase, string>>`) only ever yields
    // defined values - kept for the type narrowing TS needs below, not
    // because a real code path can produce it.
    if (!url || !localPath) {
      console.warn(`[renderCallout] ${attemptId}/${phase}: no upload URL for a rendered still, skipping`);
      return [];
    }
    return [uploadFile(localPath, url, 'image/jpeg')];
  });

  // Zero dispatched uploads means nothing rendered (or nothing rendered had
  // a matching URL) - the inputs must survive so the next launch retries,
  // never a silent, permanent loss. See the doc comment above.
  if (uploads.length === 0) {
    throw new Error(`[renderCallout] ${attemptId}: no phase rendered (or had a matching upload URL) - nothing was uploaded, leaving pending inputs in place for retry`);
  }

  await Promise.all(uploads);

  clearPendingStills(attemptId);
}

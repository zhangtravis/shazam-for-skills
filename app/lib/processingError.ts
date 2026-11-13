// Pure, zero-react-native-import on purpose (same reasoning as
// attemptPaths.ts) - a .tsx file that imports react-native can't be
// unit-tested under plain vitest (react-native's own index.js uses Flow
// syntax vitest/rollup can't parse), so any logic worth testing directly
// has to live in a file like this one instead. `ProcessingStatus` is a
// type-only import, erased at compile time, so it doesn't pull api.ts's
// real (expo-constants-importing) runtime code into this file's bundle.
import type { ProcessingStatus } from './api';

// video_clips.processing_error's shape depends on status: a ValidityResult
// object (has a real, actionable .message - e.g. "Get your full body in
// frame and re-record", crafted by the pipeline's validity gate) for
// 'invalid', or a plain caught-exception string/object for 'error' - e.g.
// a raw stack trace, file paths and command names included. Confirmed live:
// an ffprobe failure surfaced its full "Command failed: ffprobe -v quiet
// ..." invocation straight to the screen. Only 'invalid' messages are ever
// meant for a user - shazam-planning/docs/ui-design.md's own copy rule is
// "errors say what happened + what to do", not "here is the exception".
// `status` gates which case this is; the caller supplies its own generic
// fallback copy for anything this returns null for.
export function errorMessageFrom(error: unknown, status: ProcessingStatus | null): string | null {
  if (status !== 'invalid') return null;
  if (typeof error === 'string' && error.trim()) return error;
  if (error && typeof error === 'object' && 'message' in error && typeof (error as { message: unknown }).message === 'string') {
    return (error as { message: string }).message;
  }
  return null;
}

/**
 * What to show when a request fails outright, rather than "check your
 * connection" for everything.
 *
 * Two of these are rate limits and say so: the per-hour attempt quota
 * (api/src/edgeHandler.ts) and Supabase Auth's sign-in limit, which the
 * hosted API hits on behalf of every install because it mints anonymous
 * sessions server-side. Telling someone to check their connection when the
 * server asked them to wait is the kind of error message that makes people
 * retry until the limit gets worse.
 */
export function requestErrorMessage(error: unknown, fallback: string): string {
  const message = error instanceof Error ? error.message : String(error ?? '');
  if (/\/v1\/auth\/\w+ -> 429/.test(message)) return 'Too many sign-ins right now. Wait a minute and try again.';
  if (/ -> 429/.test(message)) return "You've hit the hourly attempt limit. Try again a bit later.";
  return fallback;
}

/** An uploaded video's exact local copy is required for server-timed stills.
 * A fresh selection starts a new attempt with matching local and remote bytes. */
export class MissingUploadedVideoError extends Error {
  constructor() {
    super('The uploaded local video is missing. Record or choose the clip again.');
    this.name = 'MissingUploadedVideo';
  }
}

export function missingUploadedVideoMessage(error: unknown): string | null {
  return error instanceof Error && error.name === 'MissingUploadedVideo'
    ? new MissingUploadedVideoError().message
    : null;
}

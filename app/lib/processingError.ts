// Pure, zero-react-native-import on purpose (same reasoning as
// attemptPaths.ts) - a .tsx file that imports react-native can't be
// unit-tested under plain vitest (react-native's own index.js uses Flow
// syntax vitest/rollup can't parse), so any logic worth testing directly
// has to live in a file like this one instead.
//
// video_clips.processing_error's shape depends on status: a ValidityResult
// object (has a real, actionable .message - e.g. "Get your full body in
// frame and re-record", crafted by the pipeline's validity gate) for
// 'invalid', or a plain caught-exception string for 'error'. Prefer the
// specific message over a generic fallback whenever one is actually there -
// shazam-planning/docs/ui-design.md's own copy rule is "errors say what
// happened + what to do", and the backend already wrote exactly that.
export function errorMessageFrom(error: unknown): string | null {
  if (typeof error === 'string' && error.trim()) return error;
  if (error && typeof error === 'object' && 'message' in error && typeof (error as { message: unknown }).message === 'string') {
    return (error as { message: string }).message;
  }
  return null;
}

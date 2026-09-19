/** How long before the focus frame the replay drops to slow motion: about
 * two thirds of a second, enough to see the motion arrive at the frame
 * rather than jump to it. */
export const SLOWDOWN_WINDOW_MS = 600;
export const SLOW_RATE = 0.25;

/** What the replay should do at `currentMs`: full speed, slow motion inside
 * the window, and freeze once it reaches the focus frame. Freezing at or past
 * it (not only on it) because time updates arrive every ~50 ms and will
 * rarely land exactly on the frame. */
export function playbackStep(currentMs: number, focusMs: number): { rate: number; freeze: boolean } {
  if (currentMs >= focusMs) return { rate: SLOW_RATE, freeze: true };
  if (currentMs > focusMs - SLOWDOWN_WINDOW_MS) return { rate: SLOW_RATE, freeze: false };
  return { rate: 1, freeze: false };
}

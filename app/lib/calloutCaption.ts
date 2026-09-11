/** The line under a phase's stills naming what the ring is around.
 *
 * The circle has been drawn since issue #44 and has never been labelled, so
 * an athlete sees a red ring with nothing saying whose joint it is or why it
 * is there. Null when no joint was flagged: a caption with no ring to
 * explain is worse than no caption. */
export function calloutCaption(joint: string | null, side: string | null): string | null {
  if (!joint) return null;
  return side ? `Circled: your ${side} ${joint}` : `Circled: your ${joint}`;
}

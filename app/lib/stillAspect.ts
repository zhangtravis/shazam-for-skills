/** Portrait, because a phone films portrait - but only a placeholder until a
 * real still reports its own shape. Never treat this as the shape stills ARE:
 * a hardcoded `9/16` is what cropped two-thirds off every landscape golf
 * still (see `stillAspect`). */
export const FALLBACK_STILL_ASPECT = 9 / 16;

/**
 * A key-frame still's real aspect ratio, or null if the image did not report
 * usable dimensions.
 *
 * Reference and attempt stills are NOT one shape: basketball's are 720x1280
 * (portrait, exactly 9/16 - which is why a hardcoded 9/16 looked correct for
 * a year) and golf's are 1280x720. Rendering a 1.778 image into a 0.5625 box
 * with `contentFit: cover` keeps 0.5625/1.778 = 32% of its width, cropping
 * out the club, the hands, and most of the swing.
 *
 * Returns null rather than a fallback so the caller keeps whatever aspect it
 * is already using - a still that fails to report its size should not resize
 * a pair that another still already sized correctly.
 */
export function stillAspect(width: number | null | undefined, height: number | null | undefined): number | null {
  if (typeof width !== 'number' || typeof height !== 'number') return null;
  if (!Number.isFinite(width) || !Number.isFinite(height)) return null;
  if (width <= 0 || height <= 0) return null;
  return width / height;
}

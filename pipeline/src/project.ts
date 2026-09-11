/**
 * A normalized [0,1] landmark into the pixel box an aspect-preserving,
 * fully-contained image actually paints inside a container.
 *
 * This is the counterpart to the overlay plan's own coordinate contract:
 * plan points are normalized so each rasterizer multiplies by its own
 * image's dimensions (see overlay.ts). Here the "rasterizer" is React
 * positioning a view over an <Image contentFit="contain">, which letterboxes
 * or pillarboxes rather than filling - so multiplying by the container's
 * dimensions would land the point in the wrong place on every clip whose
 * aspect differs from its container's.
 *
 * Returns the origin rather than NaN for a degenerate container or aspect:
 * onLayout legitimately fires once at 0x0 before layout settles, and a NaN
 * would position a ring off-screen with nothing logged anywhere.
 */
export function projectLandmark(
  point: readonly [number, number],
  container: { width: number; height: number },
  imageAspect: number,
): { x: number; y: number } {
  const { width, height } = container;
  if (!(width > 0) || !(height > 0) || !Number.isFinite(imageAspect) || !(imageAspect > 0)) {
    return { x: 0, y: 0 };
  }
  const containerAspect = width / height;
  // Wider than the container: full width, letterboxed top and bottom.
  const painted = imageAspect > containerAspect
    ? { width, height: width / imageAspect }
    : { width: height * imageAspect, height };
  return {
    x: (width - painted.width) / 2 + point[0] * painted.width,
    y: (height - painted.height) / 2 + point[1] * painted.height,
  };
}

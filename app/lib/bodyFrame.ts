/**
 * Framing a phase still around the athlete, so the athlete's still and the
 * reference still show the two bodies at the SAME size.
 *
 * Why: the stills were shown whole. A phone clip filmed from the baseline
 * puts the athlete at about a fifth of a 4K portrait frame, and the tennis
 * reference is landscape broadcast footage letterboxed into that portrait
 * box - so the pair showed two small figures of different sizes in a lot of
 * court, and "match your elbow to this one" was not answerable by eye.
 *
 * Every crop is sized from the body's own HEIGHT (padding included), so two
 * crops of the same box aspect put two bodies at the same on-screen height
 * whatever the source resolution, orientation or camera distance.
 *
 * Coordinates are normalized image space, [0,1] on both axes, which is what
 * the landmarks already are (pipeline/src/types.ts).
 */

/** The window of the source image to show, normalized to [0,1]. */
export interface CropRect { x: number; y: number; width: number; height: number }

/** Portrait, because every phase of every enabled skill is a standing
 * athlete. Shared by both stills of a pair - that is what makes them match. */
export const PAIR_ASPECT = 3 / 4;

/** Padding above and below the body, as a share of the body's height. The
 * top landmark is the nose/eyes, not the crown, so the head needs room. */
const VERTICAL_PAD_FRACTION = 0.16;

/** Padding either side of the body, as a share of its height. Wider than the
 * vertical pad because the implement (racket, club) extends past the wrist
 * and is not a landmark - roughly a forearm and a racket's length. */
const HORIZONTAL_PAD_FRACTION = 0.4;

/** Landmarks MediaPipe places outside the frame (an off-screen foot) come
 * back slightly outside [0,1]. Beyond this they are guesses, not positions,
 * and would drag the crop toward an edge. */
const OFF_FRAME_SLACK = 0.05;

/** Below this share of the image's height the body box is a detection
 * artefact (one landmark, or a collapsed pose), not a person - framing on it
 * would zoom into noise. */
const MIN_BODY_HEIGHT = 0.04;

interface BodyBox { left: number; right: number; top: number; bottom: number; height: number }

/** The body's bounding box in pixel-proportional units (image height = 1,
 * width = imageAspect), or null when the landmarks cannot place a body. */
function bodyBox(landmarks: Array<[number, number]> | null | undefined, imageAspect: number): BodyBox | null {
  if (!landmarks || landmarks.length === 0 || !(imageAspect > 0)) return null;
  const onFrame = landmarks.filter(([x, y]) =>
    Number.isFinite(x) && Number.isFinite(y) &&
    x >= -OFF_FRAME_SLACK && x <= 1 + OFF_FRAME_SLACK && y >= -OFF_FRAME_SLACK && y <= 1 + OFF_FRAME_SLACK);
  if (onFrame.length < 2) return null;
  const xs = onFrame.map(([x]) => x * imageAspect);
  const ys = onFrame.map(([, y]) => y);
  const box = { left: Math.min(...xs), right: Math.max(...xs), top: Math.min(...ys), bottom: Math.max(...ys) };
  const height = box.bottom - box.top;
  return height < MIN_BODY_HEIGHT ? null : { ...box, height };
}

/**
 * How tall the window must be, in multiples of the body's own height, to fit
 * this body (padding and outstretched arms included) at `boxAspect`. Null
 * when there is no body.
 *
 * A pair is framed with the LARGER of its two scales (`pairFramingScale`):
 * each still framed tight on its own would zoom an athlete with arms tucked
 * further in than one with arms out, and the two bodies would stop being the
 * same size - the one property this whole file exists for.
 */
export function framingScale(
  landmarks: Array<[number, number]> | null | undefined,
  imageAspect: number,
  boxAspect: number = PAIR_ASPECT,
): number | null {
  const box = bodyBox(landmarks, imageAspect);
  if (!box || !(boxAspect > 0)) return null;
  const forHeight = 1 + 2 * VERTICAL_PAD_FRACTION;
  const forWidth = (box.right - box.left + 2 * HORIZONTAL_PAD_FRACTION * box.height) / boxAspect / box.height;
  return Math.max(forHeight, forWidth);
}

/** The scale both stills of a pair share: the larger of the two, so neither
 * body is cut off and both render at the same height. Either side missing
 * means that side shows whole, so the other simply uses its own. */
export function pairFramingScale(a: number | null, b: number | null): number | null {
  if (a === null) return b;
  if (b === null) return a;
  return Math.max(a, b);
}

/**
 * The crop window that frames the body at `boxAspect` (width / height of the
 * box it will be shown in), or null when the landmarks cannot place a body -
 * the caller then shows the whole still, as before.
 *
 * `imageAspect` is the source image's width / height; the window's PIXEL
 * aspect equals `boxAspect`, so the image is never stretched. `scale` is the
 * window height in body heights - pass the pair's shared scale.
 */
export function bodyCropRect(
  landmarks: Array<[number, number]> | null | undefined,
  imageAspect: number,
  boxAspect: number = PAIR_ASPECT,
  scale?: number | null,
): CropRect | null {
  const box = bodyBox(landmarks, imageAspect);
  const ownScale = framingScale(landmarks, imageAspect, boxAspect);
  if (!box || ownScale === null) return null;
  let height = box.height * Math.max(scale ?? ownScale, ownScale);
  // The window can never be larger than the image in either direction. When
  // it would be (the athlete fills the frame), the largest window of this
  // aspect that fits is the best framing there is.
  height = Math.min(height, 1, imageAspect / boxAspect);
  const width = height * boxAspect;

  const x = clamp((box.left + box.right) / 2 - width / 2, 0, imageAspect - width);
  const y = clamp((box.top + box.bottom) / 2 - height / 2, 0, 1 - height);
  return { x: x / imageAspect, y, width: width / imageAspect, height };
}

/** Where a normalized image point lands inside a box showing `crop`, in the
 * box's own points - through the SAME transform `cropImageStyle` draws the
 * image with, so a ring can never drift off the joint it marks. Null when the
 * point falls outside the box. */
export function projectIntoCrop(
  point: [number, number],
  crop: CropRect,
  box: { width: number; height: number },
  imageAspect: number,
): { x: number; y: number } | null {
  const image = cropImageStyle(crop, box, imageAspect);
  const x = image.left + point[0] * image.width;
  const y = image.top + point[1] * image.height;
  if (x < 0 || x > box.width || y < 0 || y > box.height) return null;
  return { x, y };
}

/**
 * The absolute style that makes an image show `crop` inside a box of `box`
 * size: scaled up and shifted so the window fills the box.
 *
 * ONE scale for both axes, taken from the image's own aspect, so the picture
 * can never be stretched. Scaling each axis by box/crop separately (the first
 * version) was only undistorted while the box had exactly the crop's aspect -
 * and on a phone the box did not, which is what drew a stretched athlete. If
 * the box and window disagree, the window is covered (never letterboxed) and
 * centred instead of distorted.
 */
export function cropImageStyle(
  crop: CropRect,
  box: { width: number; height: number },
  imageAspect: number,
): { position: 'absolute'; width: number; height: number; left: number; top: number } {
  // The window in pixel-proportional units (image height = 1, width = imageAspect).
  const windowWidth = crop.width * imageAspect;
  const windowHeight = crop.height;
  const scale = Math.max(box.width / windowWidth, box.height / windowHeight);
  const width = imageAspect * scale;
  const height = scale;
  const left = -crop.x * width + (box.width - windowWidth * scale) / 2;
  const top = -crop.y * height + (box.height - windowHeight * scale) / 2;
  return { position: 'absolute', width, height, left, top };
}

/** Exact pixel size of each still in a side-by-side pair, from the row's
 * measured width. Set explicitly rather than negotiated by `flex: 1` +
 * `aspectRatio` + `maxHeight`: on an iPhone that combination sized each still
 * at 390x520 in a 294pt card (height clamped first, width derived from it),
 * pushing the pair off the screen. Null until the row has been measured. */
export function pairStillSize(rowWidth: number, gap: number, aspect: number = PAIR_ASPECT): { width: number; height: number } | null {
  if (!(rowWidth > gap) || !(aspect > 0)) return null;
  const width = (rowWidth - gap) / 2;
  return { width, height: width / aspect };
}

function clamp(value: number, lo: number, hi: number): number {
  return Math.min(Math.max(value, lo), Math.max(lo, hi));
}

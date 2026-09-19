import { JOINT_TO_LANDMARKS, type Point2 } from 'pipeline';

export interface Rect { x: number; y: number; width: number; height: number }

/** Where `contentFit="contain"` actually paints content of this aspect
 * inside the box. The ghost must land on the athlete's pixels, not the
 * letterbox bars. */
export function containRect(box: { width: number; height: number }, contentAspect: number): Rect {
  const boxAspect = box.width / box.height;
  if (contentAspect > boxAspect) {
    const height = box.width / contentAspect;
    return { x: 0, y: (box.height - height) / 2, width: box.width, height };
  }
  const width = box.height * contentAspect;
  return { x: (box.width - width) / 2, y: 0, width, height: box.height };
}

export function toScreen([x, y]: Point2, rect: Rect): Point2 {
  return [rect.x + x * rect.width, rect.y + y * rect.height];
}

/** A bone as an absolutely positioned View: laid out horizontally, centred
 * on the segment's midpoint, then rotated about its own centre (RN's
 * default transform origin). Views rather than react-native-svg: a new
 * native module means a new EAS build, and Views also render on web. */
export function segmentStyle(from: Point2, to: Point2, thickness: number) {
  const dx = to[0] - from[0];
  const dy = to[1] - from[1];
  const length = Math.hypot(dx, dy);
  const mid: Point2 = [(from[0] + to[0]) / 2, (from[1] + to[1]) / 2];
  return {
    left: mid[0] - length / 2,
    top: mid[1] - thickness / 2,
    width: length,
    height: thickness,
    transform: [{ rotate: `${(Math.atan2(dy, dx) * 180) / Math.PI}deg` }] as [{ rotate: string }],
  };
}

/** Landmark index of the flagged joint on the ATHLETE's side. The ghost was
 * mirrored to the athlete's side by ghostPose, so one index serves both. */
export function focusJointIndex(joint: string | null, side: 'left' | 'right' | null): number | null {
  if (!joint || !side) return null;
  const pair = JOINT_TO_LANDMARKS[joint];
  if (!pair) {
    console.error(`[ghostLayout] no landmark mapping for joint "${joint}"`);
    return null;
  }
  return side === 'right' ? pair[1] : pair[0];
}

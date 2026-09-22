import { POSE_CONNECTIONS, type Point2 } from 'pipeline';
import { cropImageStyle, type CropRect } from './bodyFrame';
import { containRect, focusJointIndex, toScreen } from './ghostLayout';

export const MIN_POSE_VISIBILITY = 0.5;
export interface PoseProjection {
  landmarks: Point2[] | null;
  visibility?: number[];
  side: 'left' | 'right' | null;
  joint: string | null;
  crop: CropRect | null;
  aspect: number;
  box: { width: number; height: number };
}

/** Overlay points go through the identical crop/contain transform as the image.
 * No reference-to-athlete warping: each skeleton belongs to its own photo. */
export function comparisonPose(input: PoseProjection) {
  const { landmarks, visibility, side, joint, crop, aspect, box } = input;
  if (!landmarks || !visibility || !(aspect > 0) || !(box.width > 0 && box.height > 0)) return { bones: [], focus: null };
  const image = crop ? cropImageStyle(crop, box, aspect) : null;
  const rect = image ? { x: image.left, y: image.top, width: image.width, height: image.height } : containRect(box, aspect);
  const points = landmarks.map((point, index) => point.every(Number.isFinite) && (visibility[index] ?? 0) >= MIN_POSE_VISIBILITY ? toScreen(point, rect) : null);
  const focusIndex = focusJointIndex(joint, side);
  const bones = POSE_CONNECTIONS.filter(([a, b]) => a >= 11 && b >= 11 && !isFinger(a) && !isFinger(b))
    .flatMap(([a, b]) => points[a] && points[b] ? [{ from: points[a]!, to: points[b]!, highlighted: a === focusIndex || b === focusIndex }] : []);
  const focus = focusIndex === null ? null : points[focusIndex] ?? null;
  const inBox = focus && focus[0] >= 0 && focus[0] <= box.width && focus[1] >= 0 && focus[1] <= box.height;
  return { bones, focus: inBox ? focus : null };
}

function isFinger(index: number) { return index >= 17 && index <= 22; }

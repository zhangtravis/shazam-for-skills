import { StyleSheet, View } from 'react-native';
import { POSE_CONNECTIONS, type Point2 } from 'pipeline';
import { focusJointIndex, segmentStyle, toScreen, type Rect } from '../lib/ghostLayout';
import { colors } from '../theme';

const BONE_THICKNESS = 3;
const ARROW_THICKNESS = 2;
// Exported so tests can pin the coincidence threshold exactly, instead of
// duplicating this number and risking drift.
export const MARKER_SIZE = 14;

/** Calculate Euclidean distance between two points. */
function distance(a: Point2, b: Point2): number {
  const dx = a[0] - b[0];
  const dy = a[1] - b[1];
  return Math.sqrt(dx * dx + dy * dy);
}

/**
 * The reference's pose drawn over the athlete: accent-coloured bones, and on
 * a flagged phase two dots at the focus joint (yours in the severity colour,
 * the target in accent) joined by a bar. The gap between those two dots is
 * the whole feedback; the cue under the video names it.
 */
export default function GhostSkeleton({ athlete, ghost, rect, focusJoint, side, severityColor }: {
  athlete: Point2[]; ghost: Point2[]; rect: Rect; focusJoint: string | null; side: 'left' | 'right' | null; severityColor: string;
}) {
  const screenGhost = ghost.map((p) => toScreen(p, rect));
  const focus = focusJointIndex(focusJoint, side);
  let you: Point2 | null = null;
  if (focus !== null) {
    if (athlete[focus]) {
      you = toScreen(athlete[focus], rect);
    } else {
      console.warn(`[GhostSkeleton] athlete landmark missing for joint "${focusJoint}" index ${focus}`);
    }
  }
  const target = focus !== null ? screenGhost[focus] : null;
  // When the athlete and target dots are very close (within MARKER_SIZE), they
  // visually coincide; render only the athlete dot to avoid a misleading arrow.
  const gapIsReal = you && target ? distance(you, target) >= MARKER_SIZE : false;
  return (
    <View style={[StyleSheet.absoluteFill, { pointerEvents: 'none' }]}>
      {POSE_CONNECTIONS.map(([a, b]) => (
        <View key={`${a}-${b}`} testID="ghost-bone" style={[styles.bone, segmentStyle(screenGhost[a], screenGhost[b], BONE_THICKNESS)]} />
      ))}
      {you && (
        <View testID="focus-you" style={[styles.marker, { left: you[0] - MARKER_SIZE / 2, top: you[1] - MARKER_SIZE / 2, backgroundColor: severityColor }]} />
      )}
      {gapIsReal && target && (
        <>
          <View testID="focus-arrow" style={[styles.arrow, segmentStyle(you!, target, ARROW_THICKNESS)]} />
          <View testID="focus-target" style={[styles.marker, styles.target, { left: target[0] - MARKER_SIZE / 2, top: target[1] - MARKER_SIZE / 2 }]} />
        </>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  bone: { position: 'absolute', backgroundColor: colors.accent, opacity: 0.75, borderRadius: BONE_THICKNESS / 2 },
  arrow: { position: 'absolute', backgroundColor: colors.onInk, opacity: 0.9 },
  marker: { position: 'absolute', width: MARKER_SIZE, height: MARKER_SIZE, borderRadius: MARKER_SIZE / 2, borderWidth: 2, borderColor: colors.onInk },
  target: { backgroundColor: colors.accent },
});

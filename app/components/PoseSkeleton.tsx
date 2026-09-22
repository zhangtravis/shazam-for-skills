import { StyleSheet, View } from 'react-native';
import { comparisonPose, type PoseProjection } from '../lib/comparisonPose';
import { segmentStyle } from '../lib/ghostLayout';
import { colors } from '../theme';

const RING_DIAMETER = 34;
export default function PoseSkeleton(props: PoseProjection) {
  const { bones, focus } = comparisonPose(props);
  return <View testID="pose-overlay" pointerEvents="none" style={StyleSheet.absoluteFill} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
    {bones.map((bone, index) => <View key={index} testID={bone.highlighted ? 'focus-bone' : 'pose-bone'} style={[
      styles.bone, segmentStyle(bone.from, bone.to, bone.highlighted ? 2.5 : 1.5),
      { backgroundColor: bone.highlighted ? colors.telestrator : colors.onInk, opacity: bone.highlighted ? 1 : 0.55 },
    ]} />)}
    {focus && <View testID="pose-focus-ring" style={[styles.ring, { left: focus[0] - RING_DIAMETER / 2, top: focus[1] - RING_DIAMETER / 2 }]} />}
  </View>;
}
const styles = StyleSheet.create({
  bone: { position: 'absolute', borderRadius: 2 },
  ring: { position: 'absolute', width: RING_DIAMETER, height: RING_DIAMETER, borderRadius: RING_DIAMETER / 2, borderWidth: 2, borderColor: colors.telestrator },
});

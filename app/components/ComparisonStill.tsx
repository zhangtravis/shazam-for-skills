import { Image } from 'expo-image';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import type { Point2 } from 'pipeline';
import { cropImageStyle, type CropRect } from '../lib/bodyFrame';
import { stillAspect } from '../lib/stillAspect';
import { stillSource } from '../lib/stillSource';
import { colors, radii, spacing, type } from '../theme';
import PoseSkeleton from './PoseSkeleton';

export interface ComparisonStillProps {
  tag: 'You' | 'Reference'; uri: string | null; failed: boolean;
  box: { width: number; height: number }; aspect: number | null; crop: CropRect | null;
  landmarks: Point2[] | null; visibility?: number[]; side: 'left' | 'right' | null;
  joint: string | null; showPose: boolean; enlarged: boolean;
  onPress: () => void; onAspect: (aspect: number) => void; onError: () => void;
}
export default function ComparisonStill(props: ComparisonStillProps) {
  const { uri, failed, box, aspect, crop, tag, enlarged } = props;
  const available = !!uri && !failed;
  return <Pressable accessibilityRole="button" accessibilityLabel={enlarged ? 'Back to comparison' : `Enlarge ${tag === 'You' ? 'your' : 'reference'} image`}
    onPress={props.onPress} disabled={!available} style={[styles.frame, box]}>
    {available ? <Image source={stillSource(uri)} accessibilityLabel={`${tag} phase frame`}
      style={crop && aspect ? cropImageStyle(crop, box, aspect) : StyleSheet.absoluteFill}
      contentFit={crop && aspect ? 'fill' : 'contain'} onError={props.onError}
      onLoad={({ source }) => {
        const measured = stillAspect(source?.width, source?.height);
        if (measured !== null) props.onAspect(measured);
        else console.warn(`[ComparisonStill] ${tag} image has no usable dimensions`);
      }} /> : <View style={styles.missing}><Text style={styles.missingText}>{uri ? 'Image unavailable' : 'Frame unavailable'}</Text></View>}
    {available && props.showPose && aspect !== null && <PoseSkeleton {...props} aspect={aspect} />}
    <View style={styles.tag} pointerEvents="none"><Text style={styles.tagText}>{tag}</Text></View>
  </Pressable>;
}
const styles = StyleSheet.create({
  frame: { backgroundColor: colors.ink, overflow: 'hidden', borderRadius: radii.still },
  missing: { flex: 1, justifyContent: 'center', alignItems: 'center', padding: spacing.md },
  missingText: { ...type.label, color: colors.mutedOnInk, textAlign: 'center' },
  tag: { position: 'absolute', left: spacing.sm, top: spacing.sm, backgroundColor: colors.scrim, paddingHorizontal: spacing.sm, paddingVertical: spacing.xs, borderRadius: 6 },
  tagText: { ...type.label, color: colors.onInk, fontSize: 12 },
});

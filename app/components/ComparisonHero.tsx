import { useState } from 'react';
import { Pressable, StyleSheet, Switch, Text, View } from 'react-native';
import type { PhaseFeedback, ReferenceFrames, StillUrls } from '../lib/api';
import { bodyCropRect, framingScale, pairFramingScale, pairStillSize, PAIR_ASPECT } from '../lib/bodyFrame';
import { phaseCue } from '../lib/phaseCue';
import { severityStyle } from '../lib/severityStyle';
import { colors, layout, spacing, type } from '../theme';
import ComparisonStill from './ComparisonStill';
import { skillLabel } from './SkillPicker';

export interface ComparisonHeroProps {
  phaseOrder: string[]; selected: string; onSelect: (phase: string) => void;
  feedback: Partial<Record<string, PhaseFeedback>> | undefined;
  athleteFrames: ReferenceFrames | null; referenceFrames: ReferenceFrames | null;
  athleteSide: 'left' | 'right' | null; stillUrls: StillUrls | null; referenceStillUrls: StillUrls | null;
  measured: boolean; failed: boolean;
}
const FRAME_GAP = 4;
const MAX_ENLARGED_WIDTH = 390;
function side(value: string | undefined) { return value === 'left' || value === 'right' ? value : null; }
function at(urls: StillUrls | null, phase: string) { return urls?.[phase as keyof StillUrls] ?? null; }

export default function ComparisonHero(props: ComparisonHeroProps) {
  const { selected, feedback, measured } = props;
  const [rowWidth, setRowWidth] = useState(0);
  const [enlarged, setEnlarged] = useState<number | null>(null);
  const [showPose, setShowPose] = useState(true);
  const [aspects, setAspects] = useState<Record<string, number>>({});
  const [failedUrls, setFailedUrls] = useState<string[]>([]);
  const phaseFeedback = measured ? feedback?.[selected] : undefined;
  const joint = phaseFeedback && phaseFeedback.severity !== 'good' ? phaseFeedback.priorityJoint : null;
  const sources = [props.athleteFrames, props.referenceFrames];
  const legacy = [at(props.stillUrls, selected), at(props.referenceStillUrls, selected)];
  const images = sources.map((source, index) => {
    const clean = source?.cleanStillUrls?.[selected] ?? null;
    const uri = clean && !failedUrls.includes(clean) ? clean : legacy[index];
    return { uri, clean: !!uri && uri === clean, aspect: uri ? aspects[uri] ?? null : null, landmarks: source?.frames[selected] ?? null };
  });
  const canToggle = images.every((image, index) => image.clean && !failedUrls.includes(image.uri!) && image.landmarks && sources[index]?.visibility?.[selected]);
  const scale = pairFramingScale(...images.map(image => image.aspect === null ? null : framingScale(image.landmarks, image.aspect)) as [number | null, number | null]);
  const pairBox = pairStillSize(rowWidth, FRAME_GAP) ?? { width: 1, height: 1 };
  const expandedWidth = Math.min(rowWidth || 1, MAX_ENLARGED_WIDTH);
  const box = enlarged === null ? pairBox : { width: expandedWidth, height: expandedWidth / PAIR_ASPECT };
  return <View style={styles.hero}>
    <View testID="comparison-frames" style={styles.frames} onLayout={event => setRowWidth(event.nativeEvent.layout.width)}>
      {images.map((image, index) => enlarged !== null && enlarged !== index ? null : <ComparisonStill
        key={`${index}:${image.uri ?? 'missing'}`} tag={index === 0 ? 'You' : 'Reference'} {...image} box={box}
        failed={!!image.uri && failedUrls.includes(image.uri)} enlarged={enlarged !== null}
        crop={image.aspect === null ? null : bodyCropRect(image.landmarks, image.aspect, PAIR_ASPECT, scale)}
        visibility={sources[index]?.visibility?.[selected]} side={index === 0 ? props.athleteSide : side(props.referenceFrames?.side)}
        joint={joint} showPose={image.clean && (canToggle ? showPose : true)}
        onPress={() => setEnlarged(enlarged === index ? null : index)}
        onAspect={aspect => { if (image.uri) setAspects(current => current[image.uri!] === aspect ? current : { ...current, [image.uri!]: aspect }); }}
        onError={() => { console.warn(`[ComparisonHero] image failed for ${selected} (${index === 0 ? 'athlete' : 'reference'})`); if (image.uri) setFailedUrls(current => [...current, image.uri!]); }}
      />)}
    </View>
    <View testID="comparison-controls" style={styles.controls}>
      {canToggle ? <View style={styles.switch}><Switch accessibilityLabel="Show pose" value={showPose} thumbColor={showPose ? colors.accent : colors.slate} onValueChange={setShowPose} trackColor={{ true: colors.accent }} /><Text style={styles.meta}>Show pose</Text></View>
        : images.some(image => image.uri && !image.clean) ? <Text style={styles.meta}>Pose embedded in older images</Text> : null}
      {enlarged !== null ? <Pressable accessibilityRole="button" onPress={() => setEnlarged(null)} style={styles.control}><Text style={styles.controlText}>Back to comparison</Text></Pressable> : <Text style={styles.meta}>Tap to enlarge</Text>}
    </View>
    <View style={styles.phases}>
      {props.phaseOrder.map(phase => <PhaseButton key={phase} narrow={rowWidth < 280} phase={phase} selected={phase === selected} onPress={() => props.onSelect(phase)} feedback={feedback?.[phase]} />)}
    </View>
    <ComparisonCue feedback={phaseFeedback} measured={measured} failed={props.failed} />
  </View>;
}

function PhaseButton({ phase, selected, onPress, feedback, narrow }: { narrow: boolean; phase: string; selected: boolean; onPress: () => void; feedback?: PhaseFeedback }) {
  const status = feedback ? severityStyle(feedback.severity).label : 'Not assessed';
  return <Pressable testID="phase-chip" accessibilityRole="button" accessibilityState={{ selected }} aria-selected={selected}
    accessibilityLabel={`${skillLabel(phase)}, ${status}`} onPress={onPress} style={[styles.phase, narrow && styles.phaseNarrow, selected && styles.phaseSelected]}>
    <Text style={[styles.phaseText, selected && styles.selectedText]}>{skillLabel(phase)}</Text>
  </Pressable>;
}
function ComparisonCue({ feedback, measured, failed }: { feedback?: PhaseFeedback; measured: boolean; failed: boolean }) {
  if (!measured) return <Text style={styles.meta}>Not measured for this skill yet</Text>;
  if (!feedback) return <Text style={styles.meta}>{failed ? 'No coaching available for this attempt' : 'Coaching is on its way'}</Text>;
  const cue = phaseCue(feedback);
  return <View testID="comparison-cue" style={styles.cueBlock}>
    {feedback.headline ? <Text style={cue ? styles.headline : styles.cue}>{feedback.headline}</Text> : null}
    {cue ? <Text style={styles.cue}>{cue}</Text> : null}
  </View>;
}
const styles = StyleSheet.create({
  hero: { gap: spacing.md }, frames: { flexDirection: 'row', gap: FRAME_GAP, justifyContent: 'center' },
  controls: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: spacing.sm },
  switch: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, minHeight: layout.minTouchTarget },
  meta: { ...type.label, fontSize: 12, flexShrink: 1 }, control: { minHeight: layout.minTouchTarget, justifyContent: 'center' },
  controlText: { ...type.label, color: colors.accent }, phases: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.xs },
  phase: { flexGrow: 1, minHeight: layout.minTouchTarget, justifyContent: 'center', alignItems: 'center', paddingHorizontal: spacing.sm, borderRadius: 10, borderTopWidth: 3, borderColor: colors.line },
  phaseNarrow: { flexBasis: '45%' },
  phaseSelected: { backgroundColor: colors.accentSoft, borderColor: colors.accent },
  phaseText: { ...type.label, fontSize: 12 }, selectedText: { color: colors.accent },
  cueBlock: { gap: spacing.xs }, headline: { ...type.label }, cue: { ...type.headline, fontSize: 21, lineHeight: 27 },
});

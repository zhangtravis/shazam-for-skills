import { Image } from 'expo-image';
import { stillSource } from '../lib/stillSource';
import { useEffect, useState } from 'react';
import { Pressable, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import type { AttemptView } from '../lib/api';
import { colors, radii, spacing, type } from '../theme';
import { skillLabel } from './SkillPicker';

export default function AttemptSummaryRow({ attempt, onPress }: { attempt: AttemptView; onPress: () => void }) {
  const small = useWindowDimensions().width < 600;
  // The first detected phase may be "address", not "setup". Sort by frame so
  // a thumbnail follows the actual movement rather than a basketball default.
  const phase = Object.entries(attempt.extraction?.phases ?? {}).sort((a, b) => a[1] - b[1])[0]?.[0] as keyof NonNullable<AttemptView['stillUrls']> | undefined;
  const date = new Date(attempt.createdAt);
  const status = attempt.status === 'complete' ? 'Reviewed' : attempt.status === 'error' || attempt.status === 'invalid' ? 'Needs another take' : 'In progress';
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={`Review ${skillLabel(attempt.skill)}, ${date.toLocaleDateString()}`}
      style={({ pressed }) => [styles.row, small && styles.rowSmall, pressed && styles.pressed]} onPress={onPress}>
      <View style={styles.stills}>
        <SummaryStill uri={phase ? attempt.stillUrls?.[phase] ?? null : null} tag="You" small={small} />
        {!small && <SummaryStill uri={phase ? attempt.reference?.stillUrls?.[phase] ?? null : null} tag="Reference" small={small} />}
      </View>
      <View style={styles.text}>
        <View style={styles.metadata}><Text style={styles.skill}>{skillLabel(attempt.skill)}</Text><Text style={styles.status}>{status}</Text></View>
        <Text style={styles.date}>{date.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })} at {date.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}</Text>
        <Text style={styles.feedback} numberOfLines={2}>{attempt.coachOutput?.overallFeedback ?? 'Open this attempt to see its progress and details.'}</Text>
      </View>
      <View style={styles.open}><Text style={styles.chevron}>↗</Text></View>
    </Pressable>
  );
}

function SummaryStill({ uri, tag, small }: { uri: string | null; tag: string; small: boolean }) {
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [uri]);
  return (
    <View style={[styles.still, small && styles.stillSmall]}>
      {failed || !uri ? <View style={styles.stillFallback}><Text style={styles.fallbackText}>No frame</Text></View> : <Image source={stillSource(uri)} accessibilityLabel={`${tag} attempt thumbnail`} style={styles.stillImage} contentFit="contain" onError={() => setFailed(true)} />}
      <View style={styles.tag}><Text style={styles.tagText}>{tag}</Text></View>
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.xl, backgroundColor: colors.panel, borderWidth: 1, borderColor: colors.line, borderRadius: 18, padding: spacing.lg },
  rowSmall: { gap: spacing.md, padding: spacing.md },
  pressed: { backgroundColor: colors.accentSoft },
  stills: { flexDirection: 'row', gap: spacing.sm },
  still: { width: 80, height: 96, borderRadius: 10, overflow: 'hidden', backgroundColor: colors.ink },
  stillSmall: { width: 58, height: 86 },
  stillImage: { flex: 1 },
  stillFallback: { flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.line },
  fallbackText: { ...type.label, fontSize: 10, fontWeight: '400' },
  tag: { position: 'absolute', bottom: spacing.xs, left: spacing.xs, backgroundColor: colors.scrim, borderRadius: 4, paddingHorizontal: spacing.xs, paddingVertical: 2 },
  tagText: { fontSize: 9, fontWeight: '600', color: colors.onInk },
  text: { flex: 1, gap: spacing.xs, minWidth: 0 },
  metadata: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, flexWrap: 'wrap' },
  skill: { ...type.label, color: colors.chalk, fontSize: 15 },
  status: { ...type.label, fontSize: 11, fontWeight: '400' },
  date: { ...type.data, color: colors.slate, fontSize: 12 },
  feedback: { ...type.body, fontSize: 14, lineHeight: 21, color: colors.slate, marginTop: spacing.xs },
  open: { width: 28, height: 28, alignItems: 'center', justifyContent: 'center', borderRadius: radii.chip, backgroundColor: colors.court },
  chevron: { fontSize: 19, color: colors.accent },
});

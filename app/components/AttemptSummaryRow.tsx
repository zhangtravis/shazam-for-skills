import { Image } from 'expo-image';
import { useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import type { AttemptView } from '../lib/api';
import { colors, radii, spacing, type } from '../theme';

/** Collapsed list-item for the "Previous attempts" history - the full
 * AttemptComparisonCard (every phase's stills + metrics + drills + overall
 * feedback) repeated per attempt is "way too long to scroll", per direct
 * user feedback. Shows just enough to recognize/triage an attempt: date,
 * the setup phase's YOU/COACH stills (the same still-frame content the
 * full card leads with), one line of overall feedback. Tap opens the full
 * AttemptComparisonCard in a modal - session.tsx owns that state, this
 * component is presentation-only (just an onPress prop). */
export default function AttemptSummaryRow({ attempt, onPress }: { attempt: AttemptView; onPress: () => void }) {
  const feedback = attempt.coachOutput?.overallFeedback;
  return (
    <Pressable style={styles.row} onPress={onPress}>
      <View style={styles.stills}>
        <SummaryStill uri={attempt.stillUrls?.setup ?? null} tag="YOU" />
        <SummaryStill uri={attempt.reference?.stillUrls?.setup ?? null} tag="COACH" />
      </View>
      <View style={styles.text}>
        <Text style={type.data}>{new Date(attempt.createdAt).toLocaleString()}</Text>
        <Text style={styles.feedback} numberOfLines={2}>
          {feedback ?? 'Tap to see full detail'}
        </Text>
      </View>
      <Text style={styles.chevron}>›</Text>
    </Pressable>
  );
}

function SummaryStill({ uri, tag }: { uri: string | null; tag: string }) {
  const [failed, setFailed] = useState(false);
  const showFallback = failed || !uri;
  return (
    <View style={styles.still}>
      {showFallback ? (
        <View style={styles.stillFallback} />
      ) : (
        <Image source={{ uri }} style={styles.stillImage} contentFit="cover" onError={() => setFailed(true)} />
      )}
      <View style={styles.tag}>
        <Text style={styles.tagText}>{tag}</Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, backgroundColor: colors.panel, borderRadius: radii.card, padding: spacing.md },
  stills: { flexDirection: 'row', gap: spacing.xs },
  still: { width: 44, aspectRatio: 9 / 16, borderRadius: radii.still, overflow: 'hidden', backgroundColor: colors.court },
  stillImage: { flex: 1 },
  stillFallback: { flex: 1, backgroundColor: colors.line },
  tag: { position: 'absolute', bottom: 2, left: 2, backgroundColor: colors.scrim, borderRadius: radii.chip, paddingHorizontal: 3 },
  tagText: { fontSize: 8, fontWeight: '700', color: colors.chalk, textTransform: 'uppercase' },
  text: { flex: 1, gap: spacing.xs },
  feedback: { fontSize: 14, lineHeight: 18, color: colors.slate },
  chevron: { fontSize: 22, color: colors.slate },
});

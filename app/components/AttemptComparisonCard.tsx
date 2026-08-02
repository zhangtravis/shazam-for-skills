import { Image } from 'expo-image';
import { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import type { AttemptView, DrillContent, SkillContent } from '../lib/api';
import { groupDiffByPhase } from '../lib/metricInfo';
import { colors, layout, radii, spacing, type } from '../theme';
import DrillCard from './DrillCard';
import MetricRow from './MetricRow';

const PHASE_LABEL: Record<string, string> = { setup: 'Setup', dip: 'Dip', release: 'Release', followThrough: 'Follow-Through' };

/**
 * One attempt, two sizes - replaces the old app's three independent,
 * un-converged implementations (PreviousAttemptCard / CurrentAttemptCard /
 * KeyFrameCard). "Frame by frame side by side" (this session's own words)
 * is literally the old Results screen's key-frame-card pattern - one row
 * per phase, user still next to reference still, both already
 * skeleton-overlaid server-side (renderKeyFrameStills) - merged with this
 * session's side-by-side-vs-reference requirement, which the old pattern
 * didn't have (it showed the user's own stills only).
 *
 * `size='featured'` is the just-finished attempt, promoted from the old
 * app's small CurrentAttemptCard to first-class, per this session's request.
 * `size='compact'` is everything in the history list - same content, tighter
 * spacing, no "JUST FINISHED" ribbon.
 */
export default function AttemptComparisonCard({
  attempt,
  skillContent,
  size = 'compact',
}: {
  attempt: AttemptView;
  skillContent: SkillContent | null;
  size?: 'compact' | 'featured';
}) {
  const featured = size === 'featured';
  const phaseGroups = attempt.diffs ? groupDiffByPhase(attempt.diffs) : [];
  const drills = resolveDrills(attempt.coachOutput?.drillNames ?? [], skillContent);

  return (
    <View style={[styles.card, featured && styles.cardFeatured]}>
      {featured && <Text style={styles.ribbon}>JUST FINISHED</Text>}
      <Text style={type.data}>{new Date(attempt.createdAt).toLocaleString()}</Text>

      {phaseGroups.map(({ phase, diffs }) => (
        <View key={phase} style={styles.phaseBlock}>
          <Text style={type.label}>{PHASE_LABEL[phase] ?? phase}</Text>
          <View style={styles.stillsRow}>
            <Still uri={attempt.stillUrls?.[phase as keyof typeof attempt.stillUrls] ?? null} tag="YOU" size={size} />
            <Still uri={attempt.reference?.stillUrls?.[phase as keyof typeof attempt.stillUrls] ?? null} tag="COACH" size={size} />
          </View>
          <View style={styles.metrics}>
            {diffs.map(({ name, diff }) => (
              <MetricRow key={name} name={name} diff={diff} />
            ))}
          </View>
        </View>
      ))}

      {attempt.coachOutput && (
        <View style={styles.overallQuote}>
          <Text style={styles.overallText}>{attempt.coachOutput.overallFeedback}</Text>
        </View>
      )}

      {attempt.coachOutput?.progressNote && (
        <View style={styles.progressNoteCard}>
          <Text style={styles.progressNoteEyebrow}>📈 Since last session</Text>
          <Text style={styles.progressNoteText}>{attempt.coachOutput.progressNote}</Text>
        </View>
      )}

      {drills.length > 0 && (
        <View style={styles.drills}>
          {drills.map((drill, i) => (
            <DrillCard key={drill.name} drill={drill} order={i + 1} />
          ))}
        </View>
      )}
    </View>
  );
}

function resolveDrills(drillNames: string[], skillContent: SkillContent | null): DrillContent[] {
  if (!skillContent) return [];
  return drillNames.map((n) => skillContent.drillCatalog.find((d) => d.name === n)).filter((d): d is DrillContent => !!d);
}

function Still({ uri, tag, size }: { uri: string | null; tag: string; size: 'compact' | 'featured' }) {
  const [failed, setFailed] = useState(false);
  const showFallback = failed || !uri;
  return (
    <View style={[styles.still, size === 'featured' && styles.stillFeatured]}>
      {showFallback ? (
        <View style={styles.stillFallback}>
          <Text style={styles.stillFallbackText}>{uri ? "Still didn't load" : 'Not detected'}</Text>
        </View>
      ) : (
        <Image source={{ uri }} style={styles.stillImage} contentFit="cover" onError={() => setFailed(true)} />
      )}
      <View style={styles.tag}>
        <Text style={type.label}>{tag}</Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  card: { backgroundColor: colors.panel, borderRadius: radii.card, padding: layout.cardPadding, gap: spacing.md },
  cardFeatured: { borderWidth: 2, borderColor: colors.telestrator },
  ribbon: { ...type.label, color: colors.telestrator },
  phaseBlock: { gap: spacing.sm },
  stillsRow: { flexDirection: 'row', gap: spacing.sm },
  still: { flex: 1, aspectRatio: 9 / 16, borderRadius: radii.still, overflow: 'hidden', backgroundColor: colors.court, maxHeight: 160 },
  stillFeatured: { maxHeight: 280 },
  stillImage: { flex: 1 },
  stillFallback: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: spacing.sm },
  stillFallbackText: { ...type.label, textAlign: 'center' },
  tag: {
    position: 'absolute',
    top: spacing.xs,
    left: spacing.xs,
    backgroundColor: colors.scrim,
    borderRadius: radii.chip,
    paddingHorizontal: spacing.sm,
    paddingVertical: spacing.xs,
  },
  metrics: { gap: spacing.xs },
  overallQuote: { borderLeftWidth: 3, borderLeftColor: colors.telestrator, paddingLeft: spacing.md },
  overallText: { ...type.body, fontSize: 18, color: colors.chalk },
  progressNoteCard: { borderLeftWidth: 3, borderLeftColor: colors.improved, paddingLeft: spacing.md, gap: spacing.xs },
  progressNoteEyebrow: { ...type.label, color: colors.improved },
  progressNoteText: { ...type.body, color: colors.chalk },
  drills: { gap: spacing.sm },
});

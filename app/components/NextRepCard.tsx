import { Pressable, StyleSheet, Text, View } from 'react-native';
import type { DrillContent, MetricDiff } from '../lib/api';
import type { MetricInfo } from '../lib/metricInfo';
import type { NextFocus, Trend } from '../lib/progress';
import { colors, layout, radii, spacing, type } from '../theme';
import { skillLabel } from './SkillPicker';

/** What a trend means said out loud, for the focus metric only. Null for the
 * trends that are not news on a flaw card (a metric that was in band both
 * times would not be the focus). */
const TREND_COPY: Partial<Record<Trend, { text: string; good: boolean }>> = {
  closer: { text: 'Closer than your last rep', good: true },
  further: { text: 'Further off than your last rep', good: false },
  'steady-out': { text: 'About where your last rep was', good: false },
  slipped: { text: 'Was in range on your last rep', good: false },
};

/**
 * The top of the results: the ONE thing to take into the next rep, and a way
 * to go do it.
 *
 * Why it leads: the card below is a full phase-by-phase breakdown, which is
 * the right reference but the wrong first read - an athlete between reps
 * needs one cue, not four sections. Which cue is arithmetic
 * (lib/progress.ts `nextFocus`); the words are the coach's own correction or
 * workOnNext, quoted, so this can never say something the phase below does not.
 */
export default function NextRepCard({
  focus,
  headline,
  metric,
  focusTrend,
  drill,
  onRecordNext,
}: {
  focus: NextFocus;
  /** The focus phase's coaching headline. */
  headline: string | null;
  metric: MetricInfo | null;
  focusTrend: Trend | null;
  drill: DrillContent | null;
  onRecordNext?: () => void;
}) {
  const sideLabel = focus.side && metric?.directions?.[focus.side].label;
  const trendCopy = focusTrend ? TREND_COPY[focusTrend] : undefined;
  return (
    <View style={styles.card} accessibilityRole="summary">
      <Text style={styles.eyebrow}>{focus.kind === 'fix' ? 'Your next rep' : 'Clean rep - your next level'}</Text>
      <View style={styles.tags}>
        <Text style={styles.tag}>{skillLabel(focus.phase)}</Text>
        {sideLabel && <Text style={[styles.tag, styles.tagFlag]}>{sideLabel}</Text>}
        {metric && !sideLabel && <Text style={styles.tag}>{metric.label}</Text>}
      </View>
      {headline && <Text style={styles.headline}>{headline}</Text>}
      {focus.cue && (
        <View style={styles.cue}>
          <Text style={styles.cueLabel}>{focus.kind === 'fix' ? 'What to feel' : 'Work on next'}</Text>
          <Text style={styles.cueText}>{focus.cue}</Text>
        </View>
      )}
      {trendCopy && <Text style={[styles.trend, { color: trendCopy.good ? IMPROVED_ON_INK : colors.mutedOnInk }]}>{trendCopy.good ? '↗ ' : ''}{trendCopy.text}</Text>}
      {drill && (
        <Text style={styles.drill}>
          <Text style={styles.drillLabel}>Drill: </Text>{drill.name}
        </Text>
      )}
      {onRecordNext && (
        <Pressable accessibilityRole="button" style={({ pressed }) => [styles.button, pressed && styles.buttonPressed]} onPress={onRecordNext}>
          <Text style={styles.buttonText}>Record your next rep</Text>
        </Pressable>
      )}
    </View>
  );
}

/** The focus metric's diff and the previous attempt's, if both exist - kept
 * out of the component so the card stays presentation only. */
export function focusDiffs(focus: NextFocus, latest: Record<string, MetricDiff> | null, previous: Record<string, MetricDiff> | null): [MetricDiff, MetricDiff] | null {
  if (!focus.metric) return null;
  const now = latest?.[focus.metric];
  const before = previous?.[focus.metric];
  return now && before ? [before, now] : null;
}

/** `colors.improved` is tuned for light cards; on `colors.ink` it drops
 * below readable contrast, so the dark card uses a lighter green. */
const IMPROVED_ON_INK = '#6FD3A2';

const styles = StyleSheet.create({
  card: { backgroundColor: colors.ink, borderRadius: radii.still, padding: spacing.xl, gap: spacing.md },
  eyebrow: { ...type.label, color: colors.telestrator, letterSpacing: 0.4, textTransform: 'uppercase', fontSize: 12 },
  tags: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  tag: { ...type.label, fontSize: 12, color: colors.onInk, backgroundColor: 'rgba(255,255,255,0.12)', borderRadius: radii.chip, paddingHorizontal: spacing.md, paddingVertical: 2, overflow: 'hidden' },
  tagFlag: { backgroundColor: 'rgba(255, 212, 71, 0.18)', color: colors.telestrator },
  headline: { ...type.headline, color: colors.onInk, fontSize: 21, lineHeight: 27 },
  cue: { gap: 2 },
  cueLabel: { ...type.label, fontSize: 10, letterSpacing: 0.6, color: colors.mutedOnInk, textTransform: 'uppercase' },
  cueText: { ...type.body, color: colors.onInk, fontSize: 17, lineHeight: 26 },
  trend: { ...type.label, fontSize: 13 },
  drill: { ...type.body, fontSize: 14, color: colors.mutedOnInk },
  drillLabel: { fontWeight: '600', color: colors.onInk },
  // Capped so a wide screen gets a button, not a 1000pt bar.
  button: { width: '100%', maxWidth: 420, marginTop: spacing.xs, backgroundColor: colors.accent, borderRadius: radii.button, minHeight: layout.buttonHeight, justifyContent: 'center', alignItems: 'center', paddingHorizontal: spacing.xl },
  buttonPressed: { opacity: 0.85 },
  buttonText: { ...type.label, color: colors.onInk, fontSize: 15 },
});

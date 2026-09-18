import { StyleSheet, Text, View } from 'react-native';
import type { AttemptView, SkillContent } from '../lib/api';
import { dayStreak, metricHistory, trend, type Trend } from '../lib/progress';
import { colors, layout, radii, spacing, type } from '../theme';

/** Enough attempts to show a pattern rather than a line of one dot. */
const MIN_ATTEMPTS_FOR_PROGRESS = 2;
/** The strip shows the most recent this many - a phone row fits them at a
 * size that still reads, and older reps say little about today's form. */
const RECENT_WINDOW = 10;

const TREND_LABEL: Record<Trend, { text: string; tone: 'good' | 'bad' | 'neutral' }> = {
  'back-in': { text: 'Back in range', tone: 'good' },
  closer: { text: 'Closer', tone: 'good' },
  holding: { text: 'Holding', tone: 'good' },
  'steady-out': { text: 'No change', tone: 'neutral' },
  further: { text: 'Further off', tone: 'bad' },
  slipped: { text: 'Slipped out', tone: 'bad' },
};

/**
 * The reason to come back: what the athlete's last reps of this skill add up
 * to. One row per metric - a dot per rep, oldest to newest, filled when that
 * rep landed in the reference band - plus how the latest moved against the one
 * before, and the practice streak.
 *
 * Built only from attempts already on screen (the history list), so it costs
 * no request of its own.
 */
export default function ProgressPanel({ attempts, skillContent, now = new Date() }: { attempts: AttemptView[]; skillContent: SkillContent; now?: Date }) {
  const mine = attempts.filter((a) => a.skill === skillContent.id);
  const measured = mine.filter((a) => a.diffs);
  const streak = dayStreak(mine, now);

  if (measured.length < MIN_ATTEMPTS_FOR_PROGRESS) {
    return (
      <View style={styles.panel}>
        <Text style={type.headline}>Your progress</Text>
        <Text style={styles.hint}>
          {measured.length === 0
            ? 'Record a rep to start tracking your form.'
            : 'One more rep and you’ll see which parts of your form are holding and which are moving.'}
        </Text>
      </View>
    );
  }

  const rows = skillContent.metrics
    .map((metric) => ({ metric, points: metricHistory(measured, metric.name).slice(-RECENT_WINDOW) }))
    .filter((row) => row.points.length > 0);

  return (
    <View style={styles.panel}>
      <View style={styles.header}>
        <Text style={type.headline}>Your progress</Text>
        <View style={styles.stats}>
          <Text style={styles.stat}>{measured.length} reps</Text>
          {streak > 1 && <Text style={[styles.stat, styles.streak]}>{streak}-day streak</Text>}
        </View>
      </View>
      <Text style={styles.hint}>Each dot is one rep, newest on the right. Filled means it landed in the reference range.</Text>
      {rows.map(({ metric, points }) => {
        const inBand = points.filter((p) => p.diff.inBand).length;
        const last = points[points.length - 1]!;
        const before = points[points.length - 2];
        const move = before ? TREND_LABEL[trend(before.diff, last.diff)] : null;
        return (
          <View key={metric.name} style={styles.row} accessible accessibilityLabel={`${metric.label}: ${inBand} of your last ${points.length} reps in range${move ? `, ${move.text}` : ''}`}>
            <View style={styles.rowHeader}>
              <Text style={styles.label} numberOfLines={2}>{metric.label}</Text>
              {move && <Text style={[styles.move, move.tone === 'good' ? styles.good : move.tone === 'bad' ? styles.bad : null]}>{move.text}</Text>}
            </View>
            <View style={styles.rowBody}>
              <View style={styles.dots}>
                {points.map((p) => (
                  <View key={p.attemptId} testID={p.diff.inBand ? 'progress-dot-in' : 'progress-dot-out'} style={[styles.dot, p.diff.inBand ? styles.dotIn : styles.dotOut]} />
                ))}
              </View>
              <Text style={styles.ratio}>{inBand}/{points.length}</Text>
            </View>
          </View>
        );
      })}
    </View>
  );
}

const DOT = 14;

const styles = StyleSheet.create({
  panel: { backgroundColor: colors.panel, borderRadius: radii.card, borderWidth: 1, borderColor: colors.line, padding: layout.cardPadding, gap: spacing.md },
  header: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: spacing.sm },
  stats: { flexDirection: 'row', gap: spacing.sm },
  stat: { ...type.label, fontSize: 12, backgroundColor: colors.court, borderRadius: radii.chip, paddingHorizontal: spacing.md, paddingVertical: 2, overflow: 'hidden' },
  streak: { backgroundColor: colors.accentSoft, color: colors.accent },
  hint: { ...type.body, fontSize: 14, lineHeight: 21, color: colors.slate },
  row: { gap: spacing.xs, paddingVertical: spacing.sm, borderTopWidth: 1, borderTopColor: colors.line },
  rowHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'baseline', gap: spacing.sm },
  label: { ...type.label, color: colors.chalk, flexShrink: 1 },
  move: { ...type.label, fontSize: 12, color: colors.slate },
  good: { color: colors.improved },
  bad: { color: colors.flag },
  rowBody: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: spacing.md },
  dots: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, flexShrink: 1 },
  dot: { width: DOT, height: DOT, borderRadius: DOT / 2, borderWidth: 2 },
  dotIn: { backgroundColor: colors.improved, borderColor: colors.improved },
  dotOut: { backgroundColor: colors.panel, borderColor: colors.flag },
  ratio: { ...type.data, fontSize: 13, color: colors.slate },
});

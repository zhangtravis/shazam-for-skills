import { Pressable, StyleSheet, Text, View } from 'react-native';
import type { MetricDiff } from '../lib/api';
import type { NextFocus, Trend } from '../lib/progress';
import { colors, layout, radii, spacing, type } from '../theme';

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
 * The bottom of the first screen: how the focus metric moved, and a way to
 * go do it again. The phase, the verdict and the cue itself now live in
 * `ReplayHero` above this card (the ghost skeleton IS the correction), so
 * repeating a headline/tags/cue block here would just double the word count
 * for no new information - see the 2026-09-19 results-feedback-redesign
 * spec. The drill name was cut for the same reason, and measured rather than
 * guessed (results.test.tsx's word-budget test, counted node by node - see
 * its own comment on why a naive `textContent` count undercounts): an
 * an 8-word cue (`PhaseFeedback.cue`'s own ceiling, shown in `ReplayHero`,
 * above this card) + the longest trend line here ("Was in range on your
 * last rep", 7 words) + a "Drill: " line here using the longest drill name
 * across content/skills/*.json ("Alignment stick down the spine", so
 * "Drill: " + 5 words = 6) + the 4-word button: 8 + 7 + 6 + 4 = 25 words on
 * the first screen, five over budget. Drop the drill line and the same
 * first screen is 8 + 7 + 4 = 19, one word under - see results.test.tsx's
 * word-budget test, which asserts exactly this total. The drill still
 * shows, once, in the "Suggested drills" section behind "See full
 * breakdown".
 */
export default function NextRepCard({
  focusTrend,
  onRecordNext,
}: {
  focusTrend: Trend | null;
  onRecordNext?: () => void;
}) {
  const trendCopy = focusTrend ? TREND_COPY[focusTrend] : undefined;
  return (
    <View style={styles.card} accessibilityRole="summary">
      {trendCopy && <Text style={[styles.trend, { color: trendCopy.good ? IMPROVED_ON_INK : colors.mutedOnInk }]}>{trendCopy.good ? '↗ ' : ''}{trendCopy.text}</Text>}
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
  trend: { ...type.label, fontSize: 13 },
  // Capped so a wide screen gets a button, not a 1000pt bar.
  button: { width: '100%', maxWidth: 420, marginTop: spacing.xs, backgroundColor: colors.accent, borderRadius: radii.button, minHeight: layout.buttonHeight, justifyContent: 'center', alignItems: 'center', paddingHorizontal: spacing.xl },
  buttonPressed: { opacity: 0.85 },
  buttonText: { ...type.label, color: colors.onInk, fontSize: 15 },
});

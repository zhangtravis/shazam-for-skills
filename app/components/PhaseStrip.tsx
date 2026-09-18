import { StyleSheet, Text, View } from 'react-native';
import type { Severity } from '../lib/api';
import { severityStyle } from '../lib/severityStyle';
import { colors, radii, spacing, type } from '../theme';
import { skillLabel } from './SkillPicker';

const MARK: Record<Severity, string> = { good: '✓', minor: '~', major: '!' };

/**
 * The whole rep at a glance: one chip per phase, in the skill's order,
 * coloured by the same severity as each phase's own verdict chip below. The
 * count line says how the rep went before the athlete reads a word of it.
 *
 * Phases with no verdict (not measured, or coaching not landed) are left
 * out of the count rather than counted as clean.
 */
export default function PhaseStrip({ phases }: { phases: Array<{ phase: string; severity: Severity | null }> }) {
  const judged = phases.filter((p): p is { phase: string; severity: Severity } => p.severity !== null);
  if (judged.length === 0) return null;
  const clean = judged.filter((p) => p.severity === 'good').length;
  return (
    <View style={styles.wrap}>
      <Text style={styles.count}>
        {clean === judged.length ? 'Every phase on reference' : `${clean} of ${judged.length} phases on reference`}
      </Text>
      <View style={styles.row}>
        {judged.map(({ phase, severity }) => {
          const style = severityStyle(severity);
          return (
            <View key={phase} style={[styles.chip, { backgroundColor: style.background }]} accessibilityLabel={`${skillLabel(phase)}: ${style.label}`}>
              <Text style={[styles.mark, { color: style.color }]}>{MARK[severity]}</Text>
              <Text style={[styles.phase, { color: style.color }]}>{skillLabel(phase)}</Text>
            </View>
          );
        })}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { gap: spacing.sm },
  count: { ...type.label, color: colors.chalk, fontSize: 14 },
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  chip: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs, borderRadius: radii.chip, paddingHorizontal: spacing.md, paddingVertical: spacing.xs },
  mark: { ...type.label, fontSize: 13, fontWeight: '700' },
  phase: { ...type.label, fontSize: 12 },
});

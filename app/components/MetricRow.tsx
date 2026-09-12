import { StyleSheet, Text, View } from 'react-native';
import type { MetricDiff } from '../lib/api';
import { metricInfoFor, UNIT_SUFFIX, roundForUnit, type MetricInfo } from '../lib/metricInfo';
import { colors, spacing, type } from '../theme';

export default function MetricRow({ name, diff, metrics }: { name: string; diff: MetricDiff; metrics: MetricInfo[] }) {
  const info = metricInfoFor(metrics, name);
  const deltaColor = diff.inBand ? colors.improved : colors.flag;
  const statusText = diff.inBand ? 'In range' : 'Focus here';

  // Degrees are a measurement an athlete never reasons in - "108°" means
  // nothing without knowing what's anatomically normal for this joint at
  // this phase, and "acute vs obtuse" isn't how anyone thinks about their
  // own elbow. The qualitative verdict IS the useful information; the
  // number under it was noise. Seconds and ratios stay numeric below -
  // "held it 0.7s" and a stance-width ratio are both intuitive on their own.
  if (info.unit === 'deg') {
    return (
      <View style={styles.row}>
        <Text style={styles.label}>{info.label}</Text>
        <Text style={[styles.statusStandalone, { color: deltaColor }]}>{statusText}</Text>
      </View>
    );
  }

  const suffix = UNIT_SUFFIX[info.unit];
  const [lo, hi] = diff.referenceRange;
  const target = lo === hi ? `${roundForUnit(lo, info.unit)}${suffix}` : `${roundForUnit(lo, info.unit)}–${roundForUnit(hi, info.unit)}${suffix}`;
  return (
    <View style={styles.row}>
      <View style={styles.description}><Text style={styles.label}>{info.label}</Text><Text style={styles.target}>Reference {target}</Text></View>
      <View style={styles.result}><Text style={[styles.value, { color: deltaColor }]}>{roundForUnit(diff.userValue, info.unit)}{suffix}</Text><Text style={[styles.status, { color: deltaColor }]}>{statusText}</Text></View>
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: spacing.sm, borderBottomWidth: 1, borderBottomColor: colors.line, paddingVertical: spacing.md },
  description: { flex: 1, gap: 2 },
  label: { ...type.label, color: colors.chalk },
  target: { ...type.data, fontSize: 12, color: colors.slate },
  result: { alignItems: 'flex-end', flexShrink: 1 },
  value: { ...type.data, fontSize: 20, lineHeight: 27, textAlign: 'right' },
  status: { ...type.label, fontSize: 10 },
  statusStandalone: { ...type.label, fontSize: 14 },
});

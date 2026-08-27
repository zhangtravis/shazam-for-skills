import { StyleSheet, Text, View } from 'react-native';
import type { MetricDiff } from '../lib/api';
import { metricInfoFor, UNIT_SUFFIX, roundForUnit, type MetricInfo } from '../lib/metricInfo';
import { colors, spacing, type } from '../theme';

// The film-room signature moment: uppercase `label` metric name on the
// left, mono `data` delta on the right - "ELBOW ANGLE" / "74° → target
// 80-90°". `inBand` is already computed server-side (pipeline's
// alignAndDiff) - this component just colors it, never recomputes it.
// A zero-width reference range (single-clip band) shows a single target
// value instead of a degenerate "80-80" range.
export default function MetricRow({ name, diff, metrics }: { name: string; diff: MetricDiff; metrics: MetricInfo[] }) {
  const info = metricInfoFor(metrics, name);
  const suffix = UNIT_SUFFIX[info.unit];
  const [lo, hi] = diff.referenceRange;
  const target = lo === hi ? `${roundForUnit(lo, info.unit)}${suffix}` : `${roundForUnit(lo, info.unit)}–${roundForUnit(hi, info.unit)}${suffix}`;
  const deltaColor = diff.inBand ? colors.improved : colors.flag;

  return (
    <View style={styles.row}>
      <Text style={[type.label, styles.label]}>{info.label}</Text>
      <Text style={[type.data, styles.value, { color: deltaColor }]}>
        {roundForUnit(diff.userValue, info.unit)}
        {suffix} → target {target}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: spacing.sm },
  label: { flex: 1, flexShrink: 1 },
  value: { flexShrink: 0, textAlign: 'right' },
});

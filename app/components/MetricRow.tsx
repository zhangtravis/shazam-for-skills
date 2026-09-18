import { StyleSheet, Text, View } from 'react-native';
import type { MetricDiff } from '../lib/api';
import { bandSide, bandTrack } from '../lib/bandTrack';
import { metricInfoFor, UNIT_SUFFIX, roundForUnit, type MetricInfo } from '../lib/metricInfo';
import { colors, radii, spacing, type } from '../theme';

/**
 * One measurement: its name, a verdict in words, and a track showing where
 * the athlete landed against the reference band.
 *
 * The verdict names the SIDE ("Straighter arm") rather than "Focus here",
 * because a flag with no direction cannot be acted on - and the side is the
 * whole correction. The track shows the distance past the band's edge, so a
 * 1-degree miss reads as the near-miss it is.
 */
export default function MetricRow({ name, diff, metrics }: { name: string; diff: MetricDiff; metrics: MetricInfo[] }) {
  const info = metricInfoFor(metrics, name);
  const side = bandSide(diff);
  const tone = diff.inBand ? colors.improved : colors.flag;
  const statusText = side
    ? info.directions?.[side].label ?? (side === 'above' ? 'Above the range' : 'Below the range')
    : 'In range';
  const track = bandTrack(diff);

  // Degrees are a measurement an athlete never reasons in - "108°" means
  // nothing without knowing what's anatomically normal for this joint at
  // this phase. The track carries direction and distance instead of the
  // number. Seconds and ratios stay numeric - "held it 0.7s" and a
  // stance-width ratio are both intuitive on their own.
  const numeric = info.unit !== 'deg';
  const suffix = UNIT_SUFFIX[info.unit];
  const [lo, hi] = diff.referenceRange;
  const target = lo === hi ? `${roundForUnit(lo, info.unit)}${suffix}` : `${roundForUnit(lo, info.unit)}–${roundForUnit(hi, info.unit)}${suffix}`;

  return (
    <View style={styles.row} accessible accessibilityLabel={`${info.label}: ${statusText}`}>
      <View style={styles.header}>
        <View style={styles.description}>
          <Text style={styles.label}>{info.label}</Text>
          {numeric && <Text style={styles.target}>Reference {target}</Text>}
        </View>
        <View style={styles.result}>
          {numeric && <Text style={[styles.value, { color: tone }]}>{roundForUnit(diff.userValue, info.unit)}{suffix}</Text>}
          <Text style={[numeric ? styles.status : styles.statusStandalone, { color: tone }]}>{statusText}</Text>
        </View>
      </View>
      {track && (
        <View style={styles.trackBlock}>
          <View testID="band-track" style={styles.track}>
            <View style={[styles.band, { left: `${track.bandStart * 100}%`, width: `${Math.max(track.bandEnd - track.bandStart, 0.01) * 100}%` }]} />
            <View style={[styles.meanTick, { left: `${track.mean * 100}%` }]} />
            <View testID="band-value" style={[styles.dot, { left: `${track.value * 100}%`, backgroundColor: tone }]} />
          </View>
          {info.directions && (
            <View style={styles.ends}>
              <Text style={styles.endLabel}>← {info.directions.below.label}</Text>
              <Text style={styles.endLabel}>{info.directions.above.label} →</Text>
            </View>
          )}
        </View>
      )}
    </View>
  );
}

const DOT_SIZE = 14;
const TRACK_HEIGHT = 8;

const styles = StyleSheet.create({
  row: { gap: spacing.sm, borderBottomWidth: 1, borderBottomColor: colors.line, paddingVertical: spacing.md },
  header: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: spacing.sm },
  description: { flex: 1, gap: 2 },
  label: { ...type.label, color: colors.chalk },
  target: { ...type.data, fontSize: 12, color: colors.slate },
  result: { alignItems: 'flex-end', flexShrink: 0, maxWidth: '50%' },
  value: { ...type.data, fontSize: 20, lineHeight: 27, textAlign: 'right' },
  status: { ...type.label, fontSize: 11, textAlign: 'right' },
  statusStandalone: { ...type.label, fontSize: 14, textAlign: 'right' },
  trackBlock: { gap: spacing.xs },
  track: { height: DOT_SIZE, justifyContent: 'center' },
  band: { position: 'absolute', height: TRACK_HEIGHT, borderRadius: radii.chip, backgroundColor: colors.improvedSoft, borderWidth: 1, borderColor: colors.improved },
  meanTick: { position: 'absolute', width: 2, height: TRACK_HEIGHT + 6, marginLeft: -1, backgroundColor: colors.improved },
  dot: { position: 'absolute', width: DOT_SIZE, height: DOT_SIZE, marginLeft: -DOT_SIZE / 2, borderRadius: DOT_SIZE / 2, borderWidth: 2, borderColor: colors.panel },
  ends: { flexDirection: 'row', justifyContent: 'space-between' },
  endLabel: { ...type.label, fontSize: 11, fontWeight: '400', color: colors.slate },
});

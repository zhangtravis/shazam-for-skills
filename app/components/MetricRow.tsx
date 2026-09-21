import { StyleSheet, Text, View } from 'react-native';
import type { MetricDiff } from '../lib/api';
import { bandSide, bandTrack } from '../lib/bandTrack';
import { metricInfoFor, type MetricInfo } from '../lib/metricInfo';
import { colors, radii, spacing, type } from '../theme';

/**
 * One measurement: its name, a verdict in words, and a track showing where
 * the athlete landed against the reference band.
 *
 * The verdict names the SIDE ("Straighter arm") rather than "Focus here",
 * because a flag with no direction cannot be acted on - and the side is the
 * whole correction. No unit ever prints a number on this screen - an
 * athlete does not reason in "108°" any more than in "0.7s" or a stance-
 * width ratio. The track carries direction and distance instead, for every
 * unit, so a near-miss still reads as the near-miss it is.
 */
export default function MetricRow({ name, diff, metrics }: { name: string; diff: MetricDiff; metrics: MetricInfo[] }) {
  const info = metricInfoFor(metrics, name);
  const side = bandSide(diff);
  const tone = diff.inBand ? colors.improved : colors.flag;
  const statusText = side
    ? info.directions?.[side].label ?? (side === 'above' ? 'Above the range' : 'Below the range')
    : 'In range';
  const track = bandTrack(diff);

  return (
    <View style={styles.row} accessible accessibilityLabel={`${info.label}: ${statusText}`}>
      <View style={styles.header}>
        <Text style={styles.label}>{info.label}</Text>
        <Text style={[styles.status, { color: tone }]}>{statusText}</Text>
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
  label: { ...type.label, color: colors.chalk, flex: 1 },
  status: { ...type.label, fontSize: 14, textAlign: 'right', flexShrink: 0, maxWidth: '50%' },
  trackBlock: { gap: spacing.xs },
  track: { height: DOT_SIZE, justifyContent: 'center' },
  band: { position: 'absolute', height: TRACK_HEIGHT, borderRadius: radii.chip, backgroundColor: colors.improvedSoft, borderWidth: 1, borderColor: colors.improved },
  meanTick: { position: 'absolute', width: 2, height: TRACK_HEIGHT + 6, marginLeft: -1, backgroundColor: colors.improved },
  dot: { position: 'absolute', width: DOT_SIZE, height: DOT_SIZE, marginLeft: -DOT_SIZE / 2, borderRadius: DOT_SIZE / 2, borderWidth: 2, borderColor: colors.panel },
  ends: { flexDirection: 'row', justifyContent: 'space-between' },
  endLabel: { ...type.label, fontSize: 11, fontWeight: '400', color: colors.slate },
});

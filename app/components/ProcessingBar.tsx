import { StyleSheet, Text, View } from 'react-native';
import type { ProcessingStatus } from '../lib/api';
import { colors, radii, spacing, type } from '../theme';

const STAGE_COPY: Record<ProcessingStatus, string> = {
  pending: 'Uploading your attempt…',
  processing: 'Tracking your joints through every frame…',
  analyzing: 'Comparing you to the reference and writing feedback…',
  complete: 'Done.',
  invalid: "That clip didn't look like a full attempt.",
  error: 'Something went wrong processing that attempt.',
};

const STAGE_ORDER: ProcessingStatus[] = ['pending', 'processing', 'analyzing', 'complete'];

/** Real, staged progress driven by video_clips.processing_status - not a
 * fake percent bar. Stages flip on real pipeline milestones (api/'s submit
 * call, mocapWorker, coachWorker), read via useAttemptPolling. */
export default function ProcessingBar({ status }: { status: ProcessingStatus | null }) {
  const failed = status === 'invalid' || status === 'error';
  const currentIdx = status ? STAGE_ORDER.indexOf(status) : -1;
  const progressPct = failed ? 100 : currentIdx >= 0 ? ((currentIdx + 1) / STAGE_ORDER.length) * 100 : 0;

  return (
    <View style={styles.container}>
      <View style={styles.track}>
        <View style={[styles.fill, { width: `${progressPct}%`, backgroundColor: failed ? colors.flag : colors.telestrator }]} />
      </View>
      <Text style={[type.label, failed && styles.failedText]}>{status ? STAGE_COPY[status] : 'Starting…'}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { gap: spacing.xs },
  track: { height: 3, backgroundColor: colors.line, borderRadius: radii.chip, overflow: 'hidden' },
  fill: { height: '100%' },
  failedText: { color: colors.flag },
});

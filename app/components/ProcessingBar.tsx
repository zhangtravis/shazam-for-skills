import { StyleSheet, Text, View } from 'react-native';
import type { ProcessingStatus } from '../lib/api';
import { errorMessageFrom } from '../lib/processingError';
import { colors, radii, spacing, type } from '../theme';

const STAGE_COPY: Record<ProcessingStatus, string> = {
  pending: 'Uploading your attempt…',
  processing: 'Tracking your joints through every frame…',
  analyzing: 'Comparing you to the reference and writing feedback…',
  complete: 'Done.',
  invalid: "That clip didn't look like a full attempt.",
  error: 'Something went wrong processing that attempt. Try again, and if it keeps failing, re-record a fresh clip.',
};

const STAGE_ORDER: ProcessingStatus[] = ['pending', 'processing', 'analyzing', 'complete'];

/** Real, staged progress driven by video_clips.processing_status - not a
 * fake percent bar. Stages flip on real pipeline milestones (api/'s
 * submit-extraction moving pending -> processing -> analyzing synchronously,
 * then coachWorker's Claude call moving analyzing -> complete - no worker
 * renders anything any more, see ADR 0018), read via useAttemptPolling. */
export default function ProcessingBar({ status, error }: { status: ProcessingStatus | null; error?: unknown }) {
  const failed = status === 'invalid' || status === 'error';
  const currentIdx = status ? STAGE_ORDER.indexOf(status) : -1;
  const progressPct = failed ? 100 : currentIdx >= 0 ? ((currentIdx + 1) / STAGE_ORDER.length) * 100 : 0;
  const label = status ? (failed ? (errorMessageFrom(error, status) ?? STAGE_COPY[status]) : STAGE_COPY[status]) : 'Starting…';

  return (
    <View style={styles.container}>
      <View style={styles.track}>
        <View style={[styles.fill, { width: `${progressPct}%`, backgroundColor: failed ? colors.flag : colors.telestrator }]} />
      </View>
      <Text style={[type.label, failed && styles.failedText]}>{label}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { gap: spacing.xs },
  track: { height: 3, backgroundColor: colors.line, borderRadius: radii.chip, overflow: 'hidden' },
  fill: { height: '100%' },
  failedText: { color: colors.flag },
});

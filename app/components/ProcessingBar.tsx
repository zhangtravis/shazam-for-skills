import { StyleSheet, Text, View } from 'react-native';
import type { ProcessingStatus } from '../lib/api';
import { errorMessageFrom } from '../lib/processingError';
import { colors, radii, spacing, type } from '../theme';

const STAGE_COPY: Record<ProcessingStatus, string> = {
  tracking: 'Tracking your swing',
  pending: 'Preparing your attempt…',
  processing: 'Tracking your joints through every frame…',
  analyzing: 'Comparing you to the reference and writing feedback…',
  complete: 'Your coaching is ready.',
  invalid: "That clip didn't look like a full attempt.",
  error: 'Something went wrong processing that attempt. Try again, and if it keeps failing, re-record a fresh clip.',
};

const STAGE_ORDER: ProcessingStatus[] = ['pending', 'tracking', 'processing', 'analyzing', 'complete'];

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
    <View style={styles.container} accessibilityLiveRegion="polite">
      <Text style={type.headline}>{failed ? 'Let’s try that again' : status === 'complete' ? 'Ready to review' : 'Finding your next step'}</Text>
      <View style={styles.track} accessibilityRole="progressbar" accessibilityLabel="Attempt processing" accessibilityValue={{ min: 0, max: STAGE_ORDER.length, now: failed ? 0 : Math.max(0, currentIdx + 1) }}>
        <View style={[styles.fill, { width: `${progressPct}%`, backgroundColor: failed ? colors.flag : colors.accent }]} />
      </View>
      <Text style={[type.label, failed && styles.failedText]}>{label}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { gap: spacing.md },
  track: { height: 6, backgroundColor: colors.line, borderRadius: radii.chip, overflow: 'hidden' },
  fill: { height: '100%' },
  failedText: { color: colors.flag },
});

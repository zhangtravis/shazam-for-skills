import { useLocalSearchParams } from 'expo-router';
import { useEffect, useState } from 'react';
import { Modal, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import AttemptComparisonCard from '../components/AttemptComparisonCard';
import AttemptSummaryRow from '../components/AttemptSummaryRow';
import ProcessingBar from '../components/ProcessingBar';
import SkillPicker from '../components/SkillPicker';
import { getSkillContent, listAttempts, listSkills, type AttemptView, type SkillContent } from '../lib/api';
import { useAttemptPolling } from '../lib/useAttemptPolling';
import { colors, layout, radii, spacing, type } from '../theme';

type HistoryFilter = 'all' | 'skill';

/**
 * The combined processing + history screen (this session's "2nd screen").
 * Single scroll: skill dropdown -> processing bar for whatever was just
 * submitted -> that attempt promoted to a featured AttemptComparisonCard
 * once complete -> past attempts, newest first, filterable to just the
 * selected skill or across all of them.
 */
export default function SessionScreen() {
  const { justSubmittedAttemptId, skill: paramSkill } = useLocalSearchParams<{ justSubmittedAttemptId?: string; skill?: string }>();
  const [skill, setSkill] = useState(paramSkill ?? 'basketball-free-throw');
  const [skillContent, setSkillContent] = useState<SkillContent | null>(null);
  const [skillContentError, setSkillContentError] = useState<string | null>(null);
  const [skillContentRetry, setSkillContentRetry] = useState(0);
  const [filter, setFilter] = useState<HistoryFilter>('all');
  const [history, setHistory] = useState<AttemptView[]>([]);
  const [historyLoading, setHistoryLoading] = useState(true);
  const [expandedAttempt, setExpandedAttempt] = useState<AttemptView | null>(null);

  const { attempt: currentAttempt } = useAttemptPolling(justSubmittedAttemptId ?? null);
  const currentComplete = currentAttempt?.status === 'complete';

  useEffect(() => {
    let cancelled = false;
    setSkillContentError(null);
    getSkillContent(skill)
      .then((content) => {
        if (!cancelled) setSkillContent(content);
      })
      .catch((err) => {
        console.error('[session] getSkillContent failed:', err);
        // phaseOrder/metrics gate the whole AttemptComparisonCard (stills,
        // phase blocks, metric rows) - a null skillContent must not fail
        // silently, or the featured card and every history row just render
        // empty with no indication anything is wrong (see task-5 review).
        if (!cancelled) setSkillContentError("Couldn't load this skill's coaching content. Try again.");
      });
    return () => {
      cancelled = true;
    };
  }, [skill, skillContentRetry]);

  useEffect(() => {
    let cancelled = false;
    setHistoryLoading(true);

    async function load() {
      try {
        const attempts =
          filter === 'skill'
            ? await listAttempts(skill)
            : await listAcrossAllSkills();
        if (!cancelled) setHistory(attempts.sort((a, b) => b.createdAt.localeCompare(a.createdAt)));
      } catch (err) {
        console.error('[session] loading attempts failed:', err);
      } finally {
        if (!cancelled) setHistoryLoading(false);
      }
    }
    load();
    return () => {
      cancelled = true;
    };
    // Re-fetches once the just-submitted attempt completes, so it also
    // appears (or updates) in the history list below, not just the
    // featured card above.
  }, [skill, filter, currentComplete]);

  return (
    <ScrollView style={styles.container} contentContainerStyle={styles.content}>
      {/* First thing on the screen, above the skill picker: this screen is
          navigated to straight from "Upload & process", so the arriving user's
          question is "is it working?", not "which skill?". Below the picker it
          sat under a control that reads as interactive chrome, which buried the
          one element that says the pipeline is running. */}
      {justSubmittedAttemptId && !currentComplete && (
        <View style={styles.processingCard}>
          <ProcessingBar status={currentAttempt?.status ?? 'pending'} error={currentAttempt?.error} />
        </View>
      )}

      <View style={styles.header}>
        <SkillPicker value={skill} onChange={setSkill} />
      </View>

      {skillContentError && (
        <View style={styles.errorBanner}>
          <Text style={styles.errorBannerText}>{skillContentError}</Text>
          <Pressable style={styles.retryButton} onPress={() => setSkillContentRetry((n) => n + 1)}>
            <Text style={styles.retryButtonText}>Retry</Text>
          </Pressable>
        </View>
      )}

      {/* Extraction lands synchronously in submit-extraction, well before
          coaching (coachWorker's Claude call, currently the dominant
          ~13-15s chunk - docs/decisions/0012-*.md) - render the card as
          soon as there's an extraction to
          show rather than waiting for the whole attempt to reach 'complete'.
          AttemptComparisonCard itself renders each still-pending piece (a
          phase's comparison, the coaching text) as its own inline spinner,
          so this doesn't jump the gun on data that isn't there yet. */}
      {currentAttempt?.extraction && (
        <AttemptComparisonCard attempt={currentAttempt} skillContent={skillContent} size="featured" />
      )}

      <View style={styles.divider} />

      <View style={styles.historyHeader}>
        <Text style={type.headline}>Previous attempts</Text>
        <View style={styles.filterRow}>
          <FilterChip label="Recent" active={filter === 'all'} onPress={() => setFilter('all')} />
          <FilterChip label="This skill" active={filter === 'skill'} onPress={() => setFilter('skill')} />
        </View>
      </View>

      {historyLoading && <Text style={styles.emptyText}>Loading…</Text>}
      {!historyLoading && history.length === 0 && <Text style={styles.emptyText}>No film yet. Record your first attempt.</Text>}

      {history
        .filter((a) => a.attemptId !== currentAttempt?.attemptId)
        .map((attempt) => (
          <AttemptSummaryRow key={attempt.attemptId} attempt={attempt} onPress={() => setExpandedAttempt(attempt)} />
        ))}

      <Modal visible={!!expandedAttempt} animationType="slide" onRequestClose={() => setExpandedAttempt(null)}>
        <ScrollView style={styles.container} contentContainerStyle={styles.modalContent}>
          <Pressable style={styles.closeButton} onPress={() => setExpandedAttempt(null)}>
            <Text style={styles.closeButtonText}>Close</Text>
          </Pressable>
          {expandedAttempt && <AttemptComparisonCard attempt={expandedAttempt} skillContent={skillContent} size="compact" />}
        </ScrollView>
      </Modal>
    </ScrollView>
  );
}

async function listAcrossAllSkills(): Promise<AttemptView[]> {
  const skills = await listSkills();
  const perSkill = await Promise.all(skills.map((s) => listAttempts(s)));
  return perSkill.flat();
}

function FilterChip({ label, active, onPress }: { label: string; active: boolean; onPress: () => void }) {
  return (
    <Pressable style={[styles.chip, active && styles.chipActive]} onPress={onPress}>
      <Text style={[type.label, active && styles.chipTextActive]}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.court },
  content: { padding: layout.screenGutter, gap: spacing.lg, paddingBottom: spacing.xxl },
  header: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  // Same errorBanner/errorBannerText convention as app/app/index.tsx's
  // record-screen errors: a scrim chip, colors.flag text - this is the
  // screen's existing error pattern, not a new one invented for this fetch.
  errorBanner: {
    backgroundColor: colors.scrim,
    borderRadius: radii.card,
    padding: layout.cardPadding,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm,
  },
  errorBannerText: { ...type.body, color: colors.flag, flex: 1 },
  retryButton: { paddingHorizontal: spacing.md, paddingVertical: spacing.xs, borderRadius: radii.chip, backgroundColor: colors.telestrator },
  retryButtonText: { ...type.label, color: colors.chalk },
  processingCard: { backgroundColor: colors.panel, borderRadius: 14, padding: layout.cardPadding },
  divider: { height: 1, backgroundColor: colors.line },
  historyHeader: { gap: spacing.sm },
  filterRow: { flexDirection: 'row', gap: spacing.sm },
  chip: { paddingHorizontal: spacing.md, paddingVertical: spacing.xs, borderRadius: 999, backgroundColor: colors.panel },
  modalContent: { padding: layout.screenGutter, gap: spacing.lg, paddingBottom: spacing.xxl },
  closeButton: { alignSelf: 'flex-end', paddingHorizontal: spacing.md, paddingVertical: spacing.sm, minHeight: layout.minTouchTarget, justifyContent: 'center' },
  // colors.chalk, not telestrator - same reasoning as AttemptComparisonCard's
  // ribbon fix: that yellow reads fine as a background/border accent, not as
  // plain text directly on the light court/panel background.
  closeButtonText: { ...type.label, color: colors.chalk },
  chipActive: { backgroundColor: colors.telestrator },
  // colors.chalk, not court - court used to be the dark background color
  // (worked as inverted/on-accent text by coincidence in the old dark
  // theme), but it's light now; chalk is the token that's actually dark.
  chipTextActive: { color: colors.chalk },
  emptyText: { ...type.body, color: colors.slate, textAlign: 'center', paddingVertical: spacing.xl },
});

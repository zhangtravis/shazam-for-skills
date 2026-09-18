import { router, useLocalSearchParams } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Modal, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import StudioHeader from '../components/StudioHeader';
import AttemptComparisonCard from '../components/AttemptComparisonCard';
import AttemptReview from '../components/AttemptReview';
import AttemptSummaryRow from '../components/AttemptSummaryRow';
import ProcessingBar from '../components/ProcessingBar';
import ProgressPanel from '../components/ProgressPanel';
import SkillPicker from '../components/SkillPicker';
import { getSkillContent, listAttempts, listSkills, type AttemptView, type SkillContent } from '../lib/api';
import { useAttemptPolling } from '../lib/useAttemptPolling';
import { previousAttempt } from '../lib/progress';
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
  const insets = useSafeAreaInsets();
  const [historyError, setHistoryError] = useState<string | null>(null);
  const [historyRetry, setHistoryRetry] = useState(0);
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

  // Toggling "Recent" <-> "This skill" re-renders with data already sitting
  // in memory - refetching both on every tap is what made switching back and
  // forth feel "horrendously slow" when nothing had actually changed.
  // Keyed on historyRetry/currentComplete too, not just filter+skill: a
  // manual retry or a just-finished attempt means a cached list IS stale,
  // and folding both into the key (rather than clearing the map in a second
  // effect) means a changed key naturally misses the cache with no separate
  // invalidation step to keep in sync with this effect's own dependencies.
  // A ref, not state: populating it must never itself trigger a re-render.
  const historyCacheRef = useRef<Map<string, AttemptView[]>>(new Map());

  useEffect(() => {
    const cacheKey = `${filter === 'skill' ? `skill:${skill}` : 'all'}:${historyRetry}:${currentComplete}`;
    const cached = historyCacheRef.current.get(cacheKey);
    if (cached) {
      setHistory(cached);
      setHistoryLoading(false);
      setHistoryError(null);
      return;
    }

    let cancelled = false;
    setHistoryLoading(true);
    setHistoryError(null);

    async function load() {
      try {
        const attempts =
          filter === 'skill'
            ? await listAttempts(skill)
            : await listAcrossAllSkills();
        const sorted = attempts.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
        historyCacheRef.current.set(cacheKey, sorted);
        if (!cancelled) setHistory(sorted);
      } catch (err) {
        console.error('[session] loading attempts failed:', err);
        if (!cancelled) setHistoryError('Your sessions couldn’t load. Check your connection and try again.');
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
  }, [skill, filter, currentComplete, historyRetry]);

  const visibleHistory = history.filter((attempt) => attempt.attemptId !== currentAttempt?.attemptId);
  // This skill's attempts, the just-finished one included - what progress and
  // "closer than your last rep" are computed from. Either history filter
  // holds them: "Recent" lists every skill, "This skill" just this one.
  const skillAttempts = [...(currentAttempt ? [currentAttempt] : []), ...visibleHistory].filter((a) => a.skill === skill);
  const recordNext = () => {
    setExpandedAttempt(null);
    router.dismissTo('/');
  };

  return (
    <View style={styles.container}>
      <StudioHeader active="session" skill={skill} />
      <ScrollView contentContainerStyle={[styles.content, { paddingBottom: insets.bottom + spacing.xxl }]}>
        {justSubmittedAttemptId && !currentComplete && <View style={styles.processingCard}><ProcessingBar status={currentAttempt?.status ?? 'pending'} error={currentAttempt?.error} /></View>}
        {/* Arriving from an upload, the rep IS the page: the 40pt hero and
            its tagline pushed the result below the fold on a phone, so they
            shrink to one line and the result starts on the first screen. */}
        <View style={[styles.heading, justSubmittedAttemptId && styles.headingCompact]}>
          <View style={styles.headingCopy}>
            <Text accessibilityRole="header" style={justSubmittedAttemptId ? type.headline : type.display}>{justSubmittedAttemptId ? 'Your rep, broken down' : 'Your film room.'}</Text>
            {!justSubmittedAttemptId && <Text style={styles.description}>Look closer. Learn something. Take it into your next attempt.</Text>}
          </View>
          <SkillPicker value={skill} onChange={setSkill} />
        </View>
        {skillContentError && <View accessibilityRole="alert" style={styles.errorBanner}><Text style={styles.errorBannerText}>{skillContentError}</Text><Pressable accessibilityRole="button" style={styles.retryButton} onPress={() => setSkillContentRetry((n) => n + 1)}><Text style={styles.retryButtonText}>Retry</Text></Pressable></View>}
        {/* Extraction lands synchronously in submit-extraction, well before
            coaching (coachWorker's Claude call, currently the dominant
            ~13-15s chunk - docs/decisions/0012-*.md) - render the card as
            soon as there's an extraction to show rather than waiting for the
            whole attempt to reach 'complete'. AttemptComparisonCard itself
            renders each still-pending piece (a phase's comparison, the
            coaching text) as its own inline spinner, so this doesn't jump the
            gun on data that isn't there yet. */}
        {currentAttempt?.extraction && <AttemptComparisonCard attempt={currentAttempt} skillContent={skillContent} size="featured" previous={previousAttempt(skillAttempts, currentAttempt)} onRecordNext={recordNext} />}
        {/* Waits for history: drawn from a half-loaded list it would show a
            streak or a trend that changes a moment later. */}
        {skillContent?.id === skill && !historyLoading && !historyError && <ProgressPanel attempts={skillAttempts} skillContent={skillContent} />}
        <View style={styles.historyHeader}>
          <View style={styles.historyTitle}><Text style={type.headline}>Previous attempts</Text>{!historyLoading && !historyError && <Text style={styles.count}>{visibleHistory.length}</Text>}</View>
          <View style={styles.filterRow}>
            <FilterChip label="Recent" active={filter === 'all'} onPress={() => setFilter('all')} />
            <FilterChip label="This skill" active={filter === 'skill'} onPress={() => setFilter('skill')} />
          </View>
        </View>
        {historyLoading && <View style={styles.emptyPanel}><ActivityIndicator color={colors.accent} /><Text style={styles.emptyText}>Loading your sessions…</Text></View>}
        {!historyLoading && historyError && <View accessibilityRole="alert" style={styles.errorBanner}><Text style={styles.errorBannerText}>{historyError}</Text><Pressable accessibilityRole="button" style={styles.retryButton} onPress={() => setHistoryRetry((n) => n + 1)}><Text style={styles.retryButtonText}>Retry history</Text></Pressable></View>}
        {!historyLoading && !historyError && visibleHistory.length === 0 && <View style={styles.emptyPanel}>
          <Text style={type.headline}>Your next chapter starts with a clip.</Text>
          <Text style={styles.emptyText}>Record an attempt to see your form, get coaching, and build on each session.</Text>
          <Pressable accessibilityRole="button" style={styles.primaryButton} onPress={() => router.dismissTo('/')}><Text style={styles.primaryButtonText}>Record an attempt</Text></Pressable>
        </View>}
        {!historyLoading && !historyError && <View style={styles.historyList}>{visibleHistory.map((attempt) => <AttemptSummaryRow key={attempt.attemptId} attempt={attempt} onPress={() => setExpandedAttempt(attempt)} />)}</View>}
        <Text style={styles.footer}>Every attempt is something to build on.</Text>
      </ScrollView>
      <Modal visible={!!expandedAttempt} animationType="slide" onRequestClose={() => setExpandedAttempt(null)}>
        <View style={[styles.container, { paddingTop: insets.top }]}>
          <View style={styles.modalHeader}><Text style={type.headline}>Attempt review</Text><Pressable accessibilityRole="button" style={styles.closeButton} onPress={() => setExpandedAttempt(null)}><Text style={styles.closeButtonText}>Close ×</Text></Pressable></View>
          <ScrollView contentContainerStyle={[styles.modalContent, { paddingBottom: insets.bottom + spacing.xxl }]}>
            {expandedAttempt && <AttemptReview key={expandedAttempt.attemptId} attempt={expandedAttempt} initialContent={skillContent} previous={previousAttempt(history, expandedAttempt)} onRecordNext={recordNext} />}
          </ScrollView>
        </View>
      </Modal>
    </View>
  );
}

async function listAcrossAllSkills(): Promise<AttemptView[]> {
  const skills = await listSkills();
  const perSkill = await Promise.all(skills.map((s) => listAttempts(s)));
  return perSkill.flat();
}

function FilterChip({ label, active, onPress }: { label: string; active: boolean; onPress: () => void }) {
  return (
    <Pressable accessibilityRole="button" accessibilityState={{ selected: active }} style={[styles.chip, active && styles.chipActive]} onPress={onPress}>
      <Text style={[type.label, active && styles.chipTextActive]}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.court },
  content: { width: '100%', maxWidth: layout.maxWidth, alignSelf: 'center', padding: layout.screenGutter, gap: spacing.xl },
  heading: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: spacing.xl, paddingVertical: spacing.xl },
  headingCompact: { paddingVertical: 0, gap: spacing.md },
  headingCopy: { gap: spacing.md, flexShrink: 1 },
  description: { ...type.body, color: colors.slate },
  processingCard: { backgroundColor: colors.panel, borderWidth: 1, borderColor: colors.line, borderRadius: radii.card, padding: layout.cardPadding },
  historyHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: spacing.lg },
  historyTitle: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  count: { ...type.label, backgroundColor: colors.line, minWidth: 28, textAlign: 'center', padding: spacing.xs, borderRadius: radii.chip },
  filterRow: { flexDirection: 'row', padding: spacing.xs, backgroundColor: colors.line, borderRadius: radii.button },
  chip: { minHeight: layout.minTouchTarget, justifyContent: 'center', paddingHorizontal: spacing.lg, borderRadius: 10 },
  chipActive: { backgroundColor: colors.panel },
  chipTextActive: { color: colors.accent },
  historyList: { gap: spacing.md },
  errorBanner: { backgroundColor: colors.flagSoft, borderRadius: radii.button, padding: spacing.lg, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: spacing.sm },
  errorBannerText: { ...type.body, color: colors.flag, flex: 1 },
  retryButton: { paddingHorizontal: spacing.md, minHeight: layout.minTouchTarget, justifyContent: 'center' },
  retryButtonText: { ...type.label, color: colors.flag },
  emptyPanel: { alignItems: 'center', gap: spacing.lg, padding: spacing.xxl, backgroundColor: colors.panel, borderRadius: radii.card, borderWidth: 1, borderColor: colors.line },
  emptyText: { ...type.body, color: colors.slate, textAlign: 'center', maxWidth: 430 },
  primaryButton: { backgroundColor: colors.accent, borderRadius: radii.button, minHeight: layout.buttonHeight, paddingHorizontal: spacing.xl, justifyContent: 'center' },
  primaryButtonText: { ...type.label, color: colors.onInk },
  modalHeader: { width: '100%', maxWidth: layout.maxWidth, alignSelf: 'center', flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingHorizontal: layout.screenGutter, minHeight: 80 },
  modalContent: { width: '100%', maxWidth: layout.maxWidth, alignSelf: 'center', paddingHorizontal: layout.screenGutter, paddingBottom: spacing.xxl },
  closeButton: { minHeight: layout.minTouchTarget, paddingHorizontal: spacing.lg, justifyContent: 'center', backgroundColor: colors.panel, borderWidth: 1, borderColor: colors.line, borderRadius: radii.button },
  closeButtonText: { ...type.label, color: colors.chalk },
  footer: { ...type.label, textAlign: 'center', fontWeight: '400', paddingVertical: spacing.xl },
});

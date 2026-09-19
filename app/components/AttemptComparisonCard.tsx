import { useEffect, useState } from 'react';
import { Pressable, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import type { AttemptView, DrillContent, ReferenceFrames, SkillContent } from '../lib/api';
import { getAttemptFrames, getReferenceFrames } from '../lib/api';
import { groupDiffByPhase } from '../lib/metricInfo';
import { colors, layout, radii, spacing, type } from '../theme';
import { skillLabel } from './SkillPicker';
import DrillCard from './DrillCard';
import NextRepCard, { focusDiffs } from './NextRepCard';
import PhaseBlock, { PendingRow } from './PhaseBlock';
import PhaseStrip from './PhaseStrip';
import ReplayHero from './ReplayHero';
import { nextFocus, trend } from '../lib/progress';
import { formatAttemptDate } from '../lib/attemptDate';

// The app writes extraction + base stills itself, on-device, before this
// screen even mounts (ADR 0018) - there is no worker in that half any more.
// coachWorker.ts writes diffs/coachOutput once its Claude call finishes
// (~13-15s, currently the dominant chunk - see docs/decisions/0012-*.md).
// Those two are independently nullable on AttemptView specifically so the
// card can render whichever half exists rather than waiting for both -
// stills and phase blocks appear as soon as extraction lands, the coaching
// section fills in behind them instead of the user staring at one blank
// spinner for the whole ~23-25s.
const FAILED_STATUSES = new Set(['invalid', 'error']);

/**
 * One attempt, two sizes - replaces the old app's three independent,
 * un-converged implementations (PreviousAttemptCard / CurrentAttemptCard /
 * KeyFrameCard). "Frame by frame side by side" (this session's own words)
 * is literally the old Results screen's key-frame-card pattern - one row
 * per phase, user still next to reference still, both already
 * skeleton-overlaid server-side (renderKeyFrameStills) - merged with this
 * session's side-by-side-vs-reference requirement, which the old pattern
 * didn't have (it showed the user's own stills only).
 *
 * `size='featured'` is the just-finished attempt, promoted from the old
 * app's small CurrentAttemptCard to first-class, per this session's request.
 * `size='compact'` is everything in the history list - same content, tighter
 * spacing, no "JUST FINISHED" ribbon.
 */
export default function AttemptComparisonCard({
  attempt,
  skillContent,
  size = 'compact',
  previous = null,
  onRecordNext,
}: {
  attempt: AttemptView;
  skillContent: SkillContent | null;
  size?: 'compact' | 'featured';
  /** The athlete's attempt of this skill just before this one, for "closer
   * than your last rep". Null when there is none or history has not loaded. */
  previous?: AttemptView | null;
  /** Where "Record your next rep" goes. Omitted, the button is not shown. */
  onRecordNext?: () => void;
}) {
  const featured = size === 'featured';
  const wide = useWindowDimensions().width >= layout.wideBreakpoint;
  // Collapsed by default (Task 7): the first screen is the replay hero plus
  // one cue plus the record button, everything else is a tap away.
  const [breakdownOpen, setBreakdownOpen] = useState(false);
  const [referenceFrames, setReferenceFrames] = useState<ReferenceFrames | null>(null);
  useEffect(() => {
    let cancelled = false;
    // getReferenceFrames caches per skill and resolves null on failure, so
    // this never throws and never refetches across cards of the same skill.
    getReferenceFrames(attempt.skill).then((frames) => { if (!cancelled) setReferenceFrames(frames); });
    return () => { cancelled = true; };
  }, [attempt.skill]);
  // The athlete's own key-frame landmarks, for framing their stills at the
  // reference's scale. Only once extraction exists - before that the route
  // has nothing to slice and would 404.
  const [attemptFrames, setAttemptFrames] = useState<ReferenceFrames | null>(null);
  const hasExtraction = !!attempt.extraction;
  useEffect(() => {
    if (!hasExtraction) return;
    let cancelled = false;
    getAttemptFrames(attempt.attemptId).then((frames) => { if (!cancelled) setAttemptFrames(frames); });
    return () => { cancelled = true; };
  }, [attempt.attemptId, hasExtraction]);
  // `skillContent` is always the currently-*selected* skill's content
  // (session.tsx's own `skill` state), but `attempt` can be any skill's
  // attempt - the "Recent" filter renders across all skills via
  // `listAcrossAllSkills()`. Passing a mismatched skillContent straight
  // through used to render a silently-empty card (phaseOrder/metrics from
  // the wrong skill match nothing in this attempt's diff) and, since
  // groupDiffByPhase above now throws on exactly that mismatch instead of
  // filtering it away, would otherwise crash this render outright the
  // moment two skills ever share a phase name (tennis is next) - app/ has
  // no ErrorBoundary. Checked before anything below reads skillContent.
  if (skillContent && skillContent.id !== attempt.skill) {
    return (
      <View style={[styles.card, featured && styles.cardFeatured]}>
        <Text style={styles.mismatchText}>
          This attempt is from a different skill ({attempt.skill}). Switch skills above to view it.
        </Text>
      </View>
    );
  }
  const failed = FAILED_STATUSES.has(attempt.status ?? '');
  // Driven by which phases extraction found (available as soon as
  // mocapWorker finishes), not by diffs (only available once coachWorker's
  // Claude call finishes) - this is what lets stills appear well before the
  // coaching text does, instead of the whole block waiting on the slower
  // half. `diffsByPhase` is looked up per phase below and is legitimately
  // still empty here for a phase whose comparison hasn't landed yet.
  const phaseOrder = skillContent?.phaseOrder ?? [];
  const knownPhases = attempt.extraction ? phaseOrder.filter((p) => attempt.extraction!.phases[p] !== undefined) : [];
  // Gated on `skillContent` itself, not on `phaseOrder.length` - an empty
  // phaseOrder means "content hasn't loaded yet" (render nothing, correct)
  // and must NOT reach groupDiffByPhase, which now throws on any diff phase
  // outside phaseOrder: called with `phaseOrder: []` while diffs are already
  // in hand, it would throw on the very first diff instead of just waiting.
  // Once skillContent has loaded, a diff phase groupDiffByPhase can't place
  // means the diff and the served skill content genuinely don't match - the
  // mismatched-skill early return above is what should prevent this from
  // firing at all, and it is right for this to throw rather than render an
  // incomplete card silently if it somehow still does.
  const diffsByPhase = new Map(
    (attempt.diffs && skillContent ? groupDiffByPhase(attempt.diffs, phaseOrder) : []).map((g) => [g.phase, g.diffs]),
  );
  // A phase can be DETECTED (it has a frame index, so it gets stills and a block
  // here) while the skill measures nothing in it - golf's `finish` is exactly
  // that, since `finishHold` was deferred for want of ground truth to tune
  // `dropMargin`. Such a phase never receives a diff, so "Comparing to
  // reference…" (rendered inside PhaseBlock) is not "not yet", it is "not
  // ever". `undefined` metrics means content that predates this field: treat
  // every phase as measured, which is the pre-existing behaviour, rather than
  // labelling them all unmeasured.
  const declaredMetrics = skillContent?.definition?.metrics;
  const measuredPhases = declaredMetrics ? new Set(declaredMetrics.map((m) => m.phase as string)) : null;
  const measuresPhase = (phase: string) => measuredPhases === null || measuredPhases.has(phase);
  const coachingPending = !attempt.coachOutput && !failed;
  const drills = resolveDrills(attempt.coachOutput?.drillNames ?? [], skillContent);
  // Waits for the coaching: before it lands there are no words to quote, and
  // a focus card with a verdict but no cue is a promise with nothing behind it.
  const focus = attempt.coachOutput ? nextFocus(attempt.diffs, attempt.coachOutput.perPhaseFeedback, phaseOrder) : null;
  const focusPair = focus ? focusDiffs(focus, attempt.diffs, previous?.diffs ?? null) : null;
  // 'left' | 'right' | null, narrowed from ExtractionSummary's plain
  // `string | null` - ReplayHero only knows how to mirror the ghost for
  // those two sides. See its own `athleteSide` prop doc.
  const rawSide = attempt.extraction?.side ?? null;
  const athleteSide = rawSide === 'left' || rawSide === 'right' ? rawSide : null;
  const stripPhases = attempt.coachOutput
    ? knownPhases.filter(measuresPhase).map((phase) => ({ phase, severity: attempt.coachOutput!.perPhaseFeedback[phase]?.severity ?? null }))
    : [];

  return (
    <View style={[styles.card, featured && styles.cardFeatured]}>
      {featured && (
        <View style={styles.ribbon}>
          <Text style={styles.ribbonText}>{attempt.status === 'complete' ? 'Latest attempt' : 'Your attempt is taking shape'}</Text>
        </View>
      )}
      <View style={styles.cardHeader}><Text style={type.headline}>{skillLabel(attempt.skill)}</Text><Text style={styles.date}>{formatAttemptDate(new Date(attempt.createdAt))}</Text></View>

      {/* The whole first read: the athlete's own clip freezing into the
          reference ghost, one cue, the trend, and the record button. Everything
          that used to sit above the fold (verdict chips, "Coach's take", the
          phase grid) is now one tap away - see the results-feedback-redesign
          spec's word budget, enforced by results.test.tsx. `key`s ReplayHero
          per attempt so its freeze/chip-selection state does not leak from a
          history row into the next one it is reused for. */}
      <View testID="first-screen" style={styles.firstScreen}>
        {phaseOrder.length > 0 && (
          <ReplayHero
            key={attempt.attemptId}
            attemptId={attempt.attemptId}
            phaseOrder={phaseOrder}
            focusPhase={focus?.phase ?? null}
            feedback={attempt.coachOutput?.perPhaseFeedback}
            athleteFrames={attemptFrames}
            referenceFrames={referenceFrames}
            athleteSide={athleteSide}
            stillUrls={attempt.stillUrls}
            referenceStillUrls={attempt.reference?.stillUrls ?? null}
          />
        )}
        {focus && (
          <NextRepCard
            focusTrend={focusPair ? trend(focusPair[0], focusPair[1]) : null}
            onRecordNext={onRecordNext}
          />
        )}
      </View>

      {/* Above the fold on purpose (Fix round 1, Task 7 review): "your
          coaching is still coming" is status the athlete shouldn't have to
          tap for, the same reason PhaseBlock's own pending/unmeasured rows
          stay outside its "Why?" gate. Same condition as before the
          breakdown existed - a failed attempt has no coaching coming, so
          `coachingPending` is already false for it. */}
      {coachingPending && knownPhases.length > 0 && <PendingRow label="Getting your coaching feedback…" />}

      <Pressable
        accessibilityRole="button" aria-expanded={breakdownOpen} accessibilityState={{ expanded: breakdownOpen }}
        onPress={() => setBreakdownOpen((open) => !open)} style={styles.breakdownToggle}
      >
        <Text style={styles.breakdownToggleText}>{breakdownOpen ? 'Hide breakdown' : 'See full breakdown'}</Text>
      </Pressable>

      {breakdownOpen && (
        <>
          <PhaseStrip phases={stripPhases} />
          {attempt.coachOutput && <View style={styles.overallQuote}><Text style={styles.coachLabel}>Coach's take</Text><Text style={styles.overallText}>{attempt.coachOutput.overallFeedback}</Text></View>}
          <View style={[styles.phaseGrid, wide && styles.phaseGridWide]}>
          {knownPhases.map((phase) => (
            <PhaseBlock
              key={phase}
              phase={phase}
              skillContent={skillContent}
              diffs={diffsByPhase.get(phase)}
              feedback={attempt.coachOutput?.perPhaseFeedback[phase]}
              youUri={attempt.stillUrls?.[phase as keyof typeof attempt.stillUrls] ?? null}
              coachUri={attempt.reference?.stillUrls?.[phase as keyof typeof attempt.stillUrls] ?? null}
              referenceLandmarks={referenceFrames?.frames[phase] ?? null}
              youLandmarks={attemptFrames?.frames[phase] ?? null}
              // The athlete's own clip's side - synchronous, present at mount
              // (extraction runs on-device before this screen renders, ADR
              // 0018). Feeds calloutCaption, which describes the ATHLETE's body.
              // Do not swap this for referenceFrames?.side: that value is async
              // and legitimately null on a fetch failure, which would silently
              // strip the side off every caption forever, not just until the
              // fetch resolves.
              side={attempt.extraction?.side ?? null}
              // The reference clip's side - async, fetched over the network, and
              // legitimately null while pending or on a 404 (see
              // getReferenceFrames's own doc comment). Feeds
              // referenceRingPosition, which indexes into the REFERENCE clip's
              // landmarks to place the ring.
              referenceSide={referenceFrames?.side ?? null}
              size={size}
              wide={wide}
              measured={measuresPhase(phase)}
              failed={failed}
            />
          ))}
          </View>

          {attempt.coachOutput?.progressNote && (
            <View style={styles.progressNoteCard}>
              <Text style={styles.progressNoteEyebrow}>Since last session</Text>
              <Text style={styles.progressNoteText}>{attempt.coachOutput.progressNote}</Text>
            </View>
          )}

          {drills.length > 0 && (
            <View style={styles.drills}>
              <View style={styles.drillsHeading}>
                <Text style={styles.drillsEyebrow}>Suggested drills</Text>
                {/* Optional and nullable on CoachOutput - absent on any row written
                    before this field existed, which must render exactly like null,
                    not like a missing-data error. */}
                {attempt.coachOutput?.drillRationale && <Text style={styles.drillsRationale}>{attempt.coachOutput.drillRationale}</Text>}
              </View>
              {drills.map((drill) => (
                <DrillCard key={drill.name} drill={drill} />
              ))}
            </View>
          )}
        </>
      )}
    </View>
  );
}

function resolveDrills(drillNames: string[], skillContent: SkillContent | null): DrillContent[] {
  if (!skillContent) return [];
  return drillNames.map((n) => skillContent.drillCatalog.find((d) => d.name === n)).filter((d): d is DrillContent => !!d);
}

const styles = StyleSheet.create({
  card: { backgroundColor: colors.panel, borderRadius: radii.card, padding: layout.cardPadding, gap: spacing.xl, borderWidth: 1, borderColor: colors.line },
  cardFeatured: { borderColor: colors.line },
  cardHeader: { gap: spacing.xs },
  date: { ...type.data, fontSize: 12, color: colors.slate },
  mismatchText: { ...type.body, color: colors.slate },
  ribbon: { alignSelf: 'flex-start', backgroundColor: colors.accentSoft, borderRadius: radii.chip, paddingHorizontal: spacing.md, paddingVertical: spacing.xs },
  ribbonText: { ...type.label, color: colors.accent },
  firstScreen: { gap: spacing.md },
  breakdownToggle: { alignSelf: 'flex-start', minHeight: layout.minTouchTarget, justifyContent: 'center' },
  breakdownToggleText: { ...type.label, color: colors.accent, fontSize: 14 },
  phaseGrid: { gap: spacing.xxl },
  phaseGridWide: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'flex-start', columnGap: spacing.xl },
  overallQuote: { backgroundColor: colors.accentSoft, borderRadius: radii.still, padding: spacing.xl, gap: spacing.sm },
  coachLabel: { ...type.label, color: colors.accent },
  overallText: { ...type.body, fontSize: 17, lineHeight: 28, color: colors.chalk, maxWidth: 850 },
  progressNoteCard: { backgroundColor: colors.improvedSoft, borderRadius: radii.still, padding: spacing.xl, gap: spacing.sm },
  progressNoteEyebrow: { ...type.label, color: colors.improved },
  drillsHeading: { gap: spacing.xs },
  drillsEyebrow: { ...type.label, color: colors.accent },
  drillsRationale: { ...type.body, fontSize: 14, color: colors.slate },
  progressNoteText: { ...type.body, color: colors.chalk },
  drills: { gap: spacing.md },
});

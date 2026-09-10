import { Image } from 'expo-image';
import { useEffect, useState } from 'react';
import { ActivityIndicator, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import type { AttemptView, DrillContent, SkillContent } from '../lib/api';
import { groupDiffByPhase } from '../lib/metricInfo';
import { FALLBACK_STILL_ASPECT, stillAspect } from '../lib/stillAspect';
import { colors, layout, radii, spacing, type } from '../theme';
import { skillLabel } from './SkillPicker';
import DrillCard from './DrillCard';
import MetricRow from './MetricRow';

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
}: {
  attempt: AttemptView;
  skillContent: SkillContent | null;
  size?: 'compact' | 'featured';
}) {
  const featured = size === 'featured';
  const wide = useWindowDimensions().width >= layout.wideBreakpoint;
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
  // reference…" below is not "not yet", it is "not ever". `undefined` metrics
  // means content that predates this field: treat every phase as measured, which
  // is the pre-existing behaviour, rather than labelling them all unmeasured.
  const declaredMetrics = skillContent?.definition?.metrics;
  const measuredPhases = declaredMetrics ? new Set(declaredMetrics.map((m) => m.phase as string)) : null;
  const measuresPhase = (phase: string) => measuredPhases === null || measuredPhases.has(phase);
  const coachingPending = !attempt.coachOutput && !failed;
  const drills = resolveDrills(attempt.coachOutput?.drillNames ?? [], skillContent);

  return (
    <View style={[styles.card, featured && styles.cardFeatured]}>
      {featured && (
        <View style={styles.ribbon}>
          <Text style={styles.ribbonText}>{attempt.status === 'complete' ? 'Latest attempt' : 'Your attempt is taking shape'}</Text>
        </View>
      )}
      <View style={styles.cardHeader}><Text style={type.headline}>{skillLabel(attempt.skill)}</Text><Text style={styles.date}>{new Date(attempt.createdAt).toLocaleString()}</Text></View>
      {attempt.coachOutput && <View style={styles.overallQuote}><Text style={styles.coachLabel}>Your coaching takeaway</Text><Text style={styles.overallText}>{attempt.coachOutput.overallFeedback}</Text></View>}
      <View style={[styles.phaseGrid, wide && styles.phaseGridWide]}>
      {knownPhases.map((phase) => {
        const diffs = diffsByPhase.get(phase);
        return (
          <View key={phase} style={[styles.phaseBlock, wide && styles.phaseBlockWide]}>
            <Text style={styles.phaseTitle}>{skillLabel(phase)}</Text>
            <PhaseStills
              youUri={attempt.stillUrls?.[phase as keyof typeof attempt.stillUrls] ?? null}
              coachUri={attempt.reference?.stillUrls?.[phase as keyof typeof attempt.stillUrls] ?? null}
              size={size}
            />
            {diffs ? (
              <View style={styles.metrics}>
                {diffs.map(({ name, diff }) => (
                  <MetricRow key={name} name={name} diff={diff} metrics={skillContent?.metrics ?? []} />
                ))}
              </View>
            ) : !measuresPhase(phase) ? (
              <Text style={styles.unmeasuredText}>Not measured for this skill yet</Text>
            ) : (
              !failed && <PendingRow label="Comparing to reference…" />
            )}
          </View>
        );
      })}
      </View>

      {coachingPending && knownPhases.length > 0 && <PendingRow label="Getting your coaching feedback…" />}

      {attempt.coachOutput?.progressNote && (
        <View style={styles.progressNoteCard}>
          <Text style={styles.progressNoteEyebrow}>Since last session</Text>
          <Text style={styles.progressNoteText}>{attempt.coachOutput.progressNote}</Text>
        </View>
      )}

      {drills.length > 0 && (
        <View style={styles.drills}>
          {drills.map((drill, i) => (
            <DrillCard key={drill.name} drill={drill} order={i + 1} />
          ))}
        </View>
      )}
    </View>
  );
}

function resolveDrills(drillNames: string[], skillContent: SkillContent | null): DrillContent[] {
  if (!skillContent) return [];
  return drillNames.map((n) => skillContent.drillCatalog.find((d) => d.name === n)).filter((d): d is DrillContent => !!d);
}

/** The in-place stand-in for whichever half of an attempt hasn't landed
 * yet - a per-phase diff comparison, or the overall coaching text - while
 * the rest of the card (stills, other phases) is already showing real data.
 * Small and inline on purpose: `ProcessingBar` above already owns the
 * macro "which pipeline stage are we on" story, this is only "this
 * specific piece isn't ready yet." */
function PendingRow({ label }: { label: string }) {
  return (
    <View style={styles.pendingRow}>
      <ActivityIndicator size="small" color={colors.slate} />
      <Text style={styles.pendingText}>{label}</Text>
    </View>
  );
}

/**
 * One phase's YOU/COACH pair, sized to the footage rather than to a constant.
 *
 * The aspect ratio used to be a hardcoded `9/16`, which is exactly
 * basketball's reference clips (720x1280) and exactly wrong for golf's
 * (1280x720): `contentFit="cover"` into a portrait box keeps only
 * 0.5625/1.778 = 32% of a landscape frame's width, so the club, the hands
 * and half the swing were cropped out of every still. Same
 * basketball-shaped-constant family as the hardcoded phase lists.
 *
 * Both stills share ONE aspect, taken from the user's own footage, so the
 * pair stays visually aligned instead of going ragged when the athlete's
 * clip and the reference clip were filmed in different orientations.
 * `contentFit` is `contain` regardless: a coaching still that crops the
 * athlete's feet or club out of frame is worse than one with a letterbox.
 */
function PhaseStills({ youUri, coachUri, size }: { youUri: string | null; coachUri: string | null; size: 'compact' | 'featured' }) {
  const [aspect, setAspect] = useState(FALLBACK_STILL_ASPECT);
  return (
    <View style={styles.stillsRow}>
      <Still uri={youUri} tag="YOU" size={size} aspect={aspect} onAspect={setAspect} />
      <Still uri={coachUri} tag="COACH" size={size} aspect={aspect} />
    </View>
  );
}

function Still({
  uri,
  tag,
  size,
  aspect,
  onAspect,
}: {
  uri: string | null;
  tag: string;
  size: 'compact' | 'featured';
  aspect: number;
  onAspect?: (aspect: number) => void;
}) {
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [uri]);
  const showFallback = failed || !uri;
  return (
    <View style={[styles.still, { aspectRatio: aspect }, size === 'featured' && styles.stillFeatured]}>
      {showFallback ? (
        <View style={styles.stillFallback}>
          <Text style={styles.stillFallbackText}>{uri ? "Still didn't load" : 'Not detected'}</Text>
        </View>
      ) : (
        <Image
          source={{ uri }}
          accessibilityLabel={`${tag} phase frame`}
          style={styles.stillImage}
          contentFit="contain"
          onError={() => setFailed(true)}
          onLoad={({ source }) => {
            const measured = stillAspect(source?.width, source?.height);
            if (measured !== null) onAspect?.(measured);
          }}
        />
      )}
      <View style={styles.tag}>
        <Text style={styles.tagText}>{tag === 'YOU' ? 'You' : 'Reference'}</Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  card: { backgroundColor: colors.panel, borderRadius: radii.card, padding: layout.cardPadding, gap: spacing.xl, borderWidth: 1, borderColor: colors.line },
  cardFeatured: { borderColor: colors.line },
  cardHeader: { gap: spacing.xs },
  date: { ...type.data, fontSize: 12, color: colors.slate },
  mismatchText: { ...type.body, color: colors.slate },
  ribbon: { alignSelf: 'flex-start', backgroundColor: colors.accentSoft, borderRadius: radii.chip, paddingHorizontal: spacing.md, paddingVertical: spacing.xs },
  ribbonText: { ...type.label, color: colors.accent },
  phaseGrid: { gap: spacing.xxl },
  phaseGridWide: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'flex-start', columnGap: spacing.xl },
  phaseBlock: { gap: spacing.md },
  phaseBlockWide: { width: '48%', flexGrow: 1 },
  phaseTitle: { ...type.headline, fontSize: 19 },
  stillsRow: { flexDirection: 'row', gap: spacing.sm },
  still: { flex: 1, borderRadius: radii.still, overflow: 'hidden', backgroundColor: colors.ink, maxHeight: 310 },
  stillFeatured: { maxHeight: 340 },
  stillImage: { flex: 1 },
  stillFallback: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: spacing.sm, minHeight: 110 },
  stillFallbackText: { ...type.label, color: colors.mutedOnInk, textAlign: 'center', fontSize: 12 },
  tag: { position: 'absolute', top: spacing.sm, left: spacing.sm, backgroundColor: colors.scrim, borderRadius: 6, paddingHorizontal: spacing.sm, paddingVertical: spacing.xs },
  tagText: { ...type.label, color: colors.onInk, fontSize: 11 },
  metrics: { gap: spacing.xs },
  pendingRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, paddingVertical: spacing.sm },
  unmeasuredText: { ...type.label, color: colors.slate, paddingVertical: spacing.sm },
  pendingText: { ...type.label, color: colors.slate },
  overallQuote: { backgroundColor: colors.accentSoft, borderRadius: radii.still, padding: spacing.xl, gap: spacing.sm },
  coachLabel: { ...type.label, color: colors.accent },
  overallText: { ...type.body, fontSize: 17, lineHeight: 28, color: colors.chalk, maxWidth: 850 },
  progressNoteCard: { backgroundColor: colors.improvedSoft, borderRadius: radii.still, padding: spacing.xl, gap: spacing.sm },
  progressNoteEyebrow: { ...type.label, color: colors.improved },
  progressNoteText: { ...type.body, color: colors.chalk },
  drills: { gap: spacing.md },
});

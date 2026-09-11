import { Image } from 'expo-image';
import { useEffect, useState } from 'react';
import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';
import type { MetricDiff, PhaseFeedback, SkillContent } from '../lib/api';
import { calloutCaption } from '../lib/calloutCaption';
import { FALLBACK_STILL_ASPECT, stillAspect } from '../lib/stillAspect';
import { colors, radii, spacing, type } from '../theme';
import { skillLabel } from './SkillPicker';
import MetricRow from './MetricRow';
import SeverityChip from './SeverityChip';

/**
 * One phase of an attempt comparison: title + verdict chip, headline, the
 * YOU/COACH still pair, the callout caption naming what the ring is around,
 * the three coaching beats, then the raw metric rows (or whichever of
 * unmeasured / pending stands in for them).
 *
 * Moved out of `AttemptComparisonCard` (which had grown to ~250 lines of
 * card chrome, phase iteration, stills and aspect math) so that card can
 * shrink back to chrome plus iteration now that each phase renders roughly
 * twice as much.
 */
export default function PhaseBlock({
  phase,
  skillContent,
  diffs,
  feedback,
  youUri,
  coachUri,
  referenceLandmarks,
  side,
  size,
  wide,
  // Both computed by AttemptComparisonCard (which keeps `measuresPhase` and
  // `failed` themselves - see its own doc comments) and threaded down as
  // plain booleans, since only the branch that *consumes* them moved here.
  // Defaulted so a caller that doesn't care (this file's own test) gets the
  // pre-existing behaviour: measured, not failed.
  measured = true,
  failed = false,
}: {
  phase: string;
  skillContent: SkillContent | null;
  diffs: Array<{ name: string; diff: MetricDiff }> | undefined;
  feedback: PhaseFeedback | undefined;
  youUri: string | null;
  coachUri: string | null;
  // Declared and threaded through in THIS task even though nothing reads
  // them until Task 11 (the reference-ring overlay) - a prop added in one
  // task and consumed in the next is cheaper than changing this signature
  // twice.
  referenceLandmarks: Array<[number, number]> | null;
  side: string | null;
  size: 'compact' | 'featured';
  wide: boolean;
  measured?: boolean;
  failed?: boolean;
}) {
  // The line under the stills naming whose joint the ring is around - null
  // (and therefore no caption at all) whenever no joint was flagged for this
  // phase. See calloutCaption's own doc comment.
  const caption = calloutCaption(feedback?.priorityJoint ?? null, side);
  return (
    <View style={[styles.phaseBlock, wide && styles.phaseBlockWide]}>
      <View style={styles.phaseHeader}>
        <Text style={styles.phaseTitle}>{skillLabel(phase)}</Text>
        {feedback?.severity && <SeverityChip severity={feedback.severity} />}
      </View>
      {feedback?.headline && <Text style={styles.headline}>{feedback.headline}</Text>}
      <PhaseStills youUri={youUri} coachUri={coachUri} size={size} />
      {caption && <Text style={styles.caption}>{caption}</Text>}
      {feedback && (
        <View style={styles.coaching}>
          {/* `observation` is the discriminator for the widened shape: every
              row written from 2026-09-10 has it, and no row written before
              does. See PhaseFeedback.feedback in coach/src/types.ts. */}
          {feedback.observation === undefined ? (
            <Text style={type.body}>{feedback.feedback}</Text>
          ) : (
            <>
              <Beat label="WHAT HAPPENED" text={feedback.observation} />
              <Beat label="WHY IT MATTERS" text={feedback.whyItMatters} />
              <Beat label="WHAT TO FEEL" text={feedback.correction} />
            </>
          )}
        </View>
      )}
      {diffs ? (
        <View style={styles.metrics}>
          {diffs.map(({ name, diff }) => (
            <MetricRow key={name} name={name} diff={diff} metrics={skillContent?.metrics ?? []} />
          ))}
        </View>
      ) : !measured ? (
        // A phase can be DETECTED (it has a frame index, so it gets stills and a
        // block here) while the skill measures nothing in it - golf's `finish` is
        // exactly that, since `finishHold` was deferred for want of ground truth to
        // tune `dropMargin`. Such a phase never receives a diff, so "Comparing to
        // reference…" below is not "not yet", it is "not ever". `measured` is
        // `true` whenever content predates this field: treat every phase as
        // measured, which is the pre-existing behaviour, rather than labelling them
        // all unmeasured. See AttemptComparisonCard's `measuresPhase`.
        <Text style={styles.unmeasuredText}>Not measured for this skill yet</Text>
      ) : (
        !failed && <PendingRow label="Comparing to reference…" />
      )}
    </View>
  );
}

/** One labelled beat. Renders nothing at all for a null - a clean phase has
 * no mechanism and no correction, and an empty labelled section reads as a
 * loading failure rather than as "nothing to fix here". */
function Beat({ label, text }: { label: string; text: string | null }) {
  if (!text) return null;
  return (
    <View style={styles.beat}>
      <Text style={styles.beatLabel}>{label}</Text>
      <Text style={type.body}>{text}</Text>
    </View>
  );
}

/** The in-place stand-in for whichever half of an attempt hasn't landed
 * yet - a per-phase diff comparison, or the overall coaching text - while
 * the rest of the card (stills, other phases) is already showing real data.
 * Small and inline on purpose: `ProcessingBar` above already owns the
 * macro "which pipeline stage are we on" story, this is only "this
 * specific piece isn't ready yet." Exported because AttemptComparisonCard
 * also uses it for its own "Getting your coaching feedback…" indicator. */
export function PendingRow({ label }: { label: string }) {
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
  phaseBlock: { gap: spacing.md },
  phaseBlockWide: { width: '48%', flexGrow: 1 },
  phaseHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: spacing.sm },
  phaseTitle: { ...type.headline, fontSize: 19 },
  headline: { ...type.headline, fontSize: 17, color: colors.chalk },
  caption: { ...type.label, fontSize: 12, color: colors.slate },
  coaching: { gap: spacing.md },
  beat: { gap: 2 },
  beatLabel: { ...type.label, fontSize: 10, letterSpacing: 0.6, color: colors.slate },
  stillsRow: { flexDirection: 'row', gap: spacing.sm },
  still: { flex: 1, borderRadius: radii.still, overflow: 'hidden', backgroundColor: colors.ink, maxHeight: 310 },
  stillFeatured: { maxHeight: 340 },
  stillImage: { flex: 1 },
  stillFallback: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: spacing.sm, minHeight: 110 },
  stillFallbackText: { ...type.label, color: colors.mutedOnInk, textAlign: 'center', fontSize: 12 },
  tag: { position: 'absolute', top: spacing.sm, left: spacing.sm, backgroundColor: colors.scrim, borderRadius: 6, paddingHorizontal: spacing.sm, paddingVertical: spacing.xs },
  tagText: { ...type.label, color: colors.onInk, fontSize: 11 },
  metrics: { gap: spacing.xs },
  unmeasuredText: { ...type.label, color: colors.slate, paddingVertical: spacing.sm },
  pendingRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, paddingVertical: spacing.sm },
  pendingText: { ...type.label, color: colors.slate },
});

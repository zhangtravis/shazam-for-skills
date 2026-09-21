import { Image } from 'expo-image';
import { stillSource } from '../lib/stillSource';
import { useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import type { MetricDiff, PhaseFeedback, SkillContent } from '../lib/api';
import { calloutCaption } from '../lib/calloutCaption';
import { phaseCue } from '../lib/phaseCue';
import { FALLBACK_STILL_ASPECT, stillAspect } from '../lib/stillAspect';
import { REFERENCE_RING_SIZE, referenceRingPosition } from '../lib/referenceRing';
import { bodyCropRect, cropImageStyle, framingScale, pairFramingScale, pairStillSize, PAIR_ASPECT, type CropRect } from '../lib/bodyFrame';
import { colors, layout, radii, spacing, type } from '../theme';
import { skillLabel } from './SkillPicker';
import MetricRow from './MetricRow';
import SeverityChip from './SeverityChip';

/**
 * One phase of an attempt comparison. Two shapes (word-cut round 2):
 *
 * A CLEAN phase (severity 'good') is two lines and nothing else: title +
 * verdict chip, the YOU/COACH still pair, the coach's headline, and the
 * one-line cue. No caption, no beats, no metric rows, no "Why?" - a phase
 * with nothing wrong has nothing behind it worth a tap.
 *
 * A FLAWED phase shows the same still pair, the callout caption naming what
 * the ring is around, the headline and the cue, all without a tap. The three
 * coaching beats (WHAT HAPPENED / WHY IT MATTERS / WHAT TO FEEL) and the raw
 * metric rows stay behind "Why?".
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
  youLandmarks = null,
  side,
  referenceSide,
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
  // The reference's key-frame landmarks: place the ring, and frame the
  // reference still around its athlete.
  referenceLandmarks: Array<[number, number]> | null;
  // The athlete's own key-frame landmarks - frame the YOU still around the
  // body so it matches the reference's scale. Null shows the still whole.
  youLandmarks?: Array<[number, number]> | null;
  // The ATHLETE's own clip's side. Feeds calloutCaption only - the text is
  // about the athlete's body ("Circled: your right hip"), so it must use the
  // athlete's own synchronous extraction data, never the async reference
  // fetch (which can be null on failure - see AttemptComparisonCard).
  side: string | null;
  // The REFERENCE clip's side. Feeds referenceRingPosition only - it indexes
  // into referenceLandmarks, which are the reference clip's own points, so
  // it must use the reference clip's own side, not the athlete's.
  referenceSide: string | null;
  size: 'compact' | 'featured';
  wide: boolean;
  measured?: boolean;
  failed?: boolean;
}) {
  // The line under the stills naming whose joint the ring is around - null
  // (and therefore no caption at all) whenever no joint was flagged for this
  // phase. See calloutCaption's own doc comment.
  const caption = calloutCaption(feedback?.priorityJoint ?? null, side);
  // Collapsed by default: the one-line cue above is the phase's first read,
  // the same as ReplayHero's - the beats and metric rows are the "why",
  // which belongs behind a tap once "See full breakdown" is already open.
  const [whyOpen, setWhyOpen] = useState(false);
  const cue = phaseCue(feedback);
  // A phase with nothing wrong (severity 'good') has nothing behind it worth
  // a tap (word-cut round 2, Travis's own shape): title + chip, stills,
  // headline, cue - full stop. No observation, no keepDoing/workOnNext, no
  // metric rows, and therefore no "Why?" button at all.
  const isClean = feedback?.severity === 'good';
  // The metric rows only need `diffs` (raw numbers), not `feedback` (the
  // coach's words) - a phase can have one without the other, e.g. mid-poll,
  // when diffs have landed but this phase's coaching hasn't yet. Either one
  // is something to open "Why?" for - unless the phase is clean, which never
  // gets a "Why?" regardless of what's in diffs or feedback.
  const hasWhyContent = !isClean && (!!feedback || !!diffs);
  return (
    <View style={[styles.phaseBlock, wide && styles.phaseBlockWide]}>
      <View style={styles.phaseHeader}>
        <Text style={styles.phaseTitle}>{skillLabel(phase)}</Text>
        {feedback?.severity && <SeverityChip severity={feedback.severity} />}
      </View>
      <PhaseStills youUri={youUri} coachUri={coachUri} size={size} youLandmarks={youLandmarks} referenceLandmarks={referenceLandmarks} joint={feedback?.priorityJoint ?? null} referenceSide={referenceSide} wide={wide} />
      {caption && <Text style={styles.caption}>{caption}</Text>}
      {/* The headline sits with the cue now, outside "Why?", for every phase
          that has one - clean or flawed (word-cut round 2). It is the
          verdict Travis wants visible without a tap, not a restatement to
          hide behind one; the severity chip above is a colour, not a
          sentence, so this is the only place the verdict is actually said. */}
      {feedback?.headline && <Text style={styles.headline}>{feedback.headline}</Text>}
      {cue && <Text style={styles.cue}>{cue}</Text>}
      {hasWhyContent && (
        <Pressable
          accessibilityRole="button" aria-expanded={whyOpen} accessibilityState={{ expanded: whyOpen }}
          onPress={() => setWhyOpen((open) => !open)} style={styles.whyButton}
        >
          <Text style={styles.whyButtonText}>{whyOpen ? 'Hide why' : 'Why?'}</Text>
        </Pressable>
      )}
      {/* A clean phase (isClean) never opens - hasWhyContent is already false
          for it, so whyOpen can never become true, but the guard is repeated
          here too since this block would otherwise read feedback fields
          (whyItMatters, correction, keepDoing, workOnNext) that a clean
          phase's shape doesn't put on screen at all any more. */}
      {!isClean && whyOpen && feedback && (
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
              {/* keepDoing/workOnNext are only ever populated on a clean
                  phase (coach/src/types.ts), which never reaches this block -
                  so these are dead in practice and kept only so a legacy row
                  that somehow carries both shapes still renders safely rather
                  than dropping data silently. */}
              <Beat label="KEEP DOING" text={feedback.keepDoing ?? null} />
              <Beat label="WORK ON NEXT" text={feedback.workOnNext ?? null} />
            </>
          )}
        </View>
      )}
      {!isClean && (
        diffs ? (
          whyOpen && (
            <View style={styles.metrics}>
              {diffs.map(({ name, diff }) => (
                <MetricRow key={name} name={name} diff={diff} metrics={skillContent?.metrics ?? []} />
              ))}
            </View>
          )
        ) : !measured ? (
          // A phase can be DETECTED (it has a frame index, so it gets stills and a
          // block here) while the skill measures nothing in it - golf's `finish` is
          // exactly that, since `finishHold` was deferred for want of ground truth to
          // tune `dropMargin`. Such a phase never receives a diff, so "Comparing to
          // reference…" below is not "not yet", it is "not ever". `measured` is
          // `true` whenever content predates this field: treat every phase as
          // measured, which is the pre-existing behaviour, rather than labelling them
          // all unmeasured. See AttemptComparisonCard's `measuresPhase`. Pending and
          // unmeasured are status, not coaching, so they stay outside `whyOpen`.
          <Text style={styles.unmeasuredText}>Not measured for this skill yet</Text>
        ) : (
          !failed && <PendingRow label="Comparing to reference…" />
        )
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
 * One phase's YOU/COACH pair.
 *
 * With both bodies' key-frame landmarks in hand, each still is FRAMED around
 * its athlete at one shared scale (lib/bodyFrame.ts) and the two sit side by
 * side at the same portrait aspect - so the athlete's body and the
 * reference's are the same height on screen and can be read joint for joint.
 * Shown whole, a baseline phone clip's athlete filled a fifth of the frame
 * and the landscape broadcast reference sat letterboxed in a portrait box:
 * two small figures of different sizes, not a comparison.
 *
 * Without landmarks for either side (older rows, a failed fetch) the pair
 * falls back to the original presentation: both whole, one shared aspect
 * taken from the athlete's footage, `contain` so nothing is cropped away.
 */
function PhaseStills({
  youUri,
  coachUri,
  size,
  youLandmarks,
  referenceLandmarks,
  joint,
  referenceSide,
  wide,
}: {
  youUri: string | null;
  coachUri: string | null;
  size: 'compact' | 'featured';
  youLandmarks?: Array<[number, number]> | null;
  referenceLandmarks?: Array<[number, number]> | null;
  joint?: string | null;
  // The REFERENCE clip's side - used only to index into referenceLandmarks
  // below, never to describe the athlete. See PhaseBlock's own prop comment.
  referenceSide?: string | null;
  wide?: boolean;
}) {
  const [aspect, setAspect] = useState(FALLBACK_STILL_ASPECT);
  const [youImageAspect, setYouImageAspect] = useState<number | null>(null);
  const [coachImageAspect, setCoachImageAspect] = useState<number | null>(null);
  const framed = !!youLandmarks || !!referenceLandmarks;
  const youScale = youImageAspect === null ? null : framingScale(youLandmarks, youImageAspect);
  const coachScale = coachImageAspect === null ? null : framingScale(referenceLandmarks, coachImageAspect);
  const scale = pairFramingScale(youScale, coachScale);
  const youCrop = youImageAspect === null ? null : bodyCropRect(youLandmarks, youImageAspect, PAIR_ASPECT, scale);
  const coachCrop = coachImageAspect === null ? null : bodyCropRect(referenceLandmarks, coachImageAspect, PAIR_ASPECT, scale);
  // Framed stills get an exact size from the row's measured width - see
  // pairStillSize for why they are not left to flex + aspectRatio + maxHeight.
  const [rowWidth, setRowWidth] = useState(0);
  // Until the row has measured itself (one layout pass), a framed still holds
  // a 1x1 placeholder rather than falling back to the flex layout.
  const framedSize = framed ? pairStillSize(rowWidth, spacing.sm) ?? UNMEASURED_STILL : null;
  const boxAspect = framed ? PAIR_ASPECT : aspect;
  return (
    <View style={[styles.stillsRow, (wide || framed) && styles.stillsRowWide]} onLayout={(e) => setRowWidth(e.nativeEvent.layout.width)}>
      <Still uri={youUri} tag="YOU" size={size} aspect={boxAspect} fixedSize={framedSize} crop={youCrop} onImageAspect={(a) => { setYouImageAspect(a); setAspect(a); }} />
      <Still uri={coachUri} tag="COACH" size={size} aspect={boxAspect} fixedSize={framedSize} crop={coachCrop} onImageAspect={setCoachImageAspect} referenceLandmarks={referenceLandmarks} joint={joint} referenceSide={referenceSide} />
    </View>
  );
}

function Still({
  uri,
  tag,
  size,
  aspect,
  fixedSize,
  crop,
  onImageAspect,
  referenceLandmarks,
  joint,
  referenceSide,
}: {
  uri: string | null;
  tag: string;
  size: 'compact' | 'featured';
  aspect: number;
  /** Exact box size for a framed pair; null lays the still out by flex and
   * aspect ratio, the unframed presentation. */
  fixedSize: { width: number; height: number } | null;
  crop: CropRect | null;
  onImageAspect?: (aspect: number) => void;
  referenceLandmarks?: Array<[number, number]> | null;
  joint?: string | null;
  referenceSide?: string | null;
}) {
  const [failed, setFailed] = useState(false);
  const [loadedImage, setLoadedImage] = useState<{ uri: string; aspect: number } | null>(null);
  const [container, setContainer] = useState({ width: 0, height: 0 });
  useEffect(() => setFailed(false), [uri]);
  const showFallback = failed || !uri;
  // Only render the ring on the reference (COACH) still: the athlete's own
  // still has its callout burned in on the phone (overlay pass 2).
  // The pair shares a layout aspect, but each image paints a different
  // rectangle. Project onto this image (and its crop), never the athlete's box.
  const imageAspect = loadedImage?.uri === uri ? loadedImage.aspect : null;
  const ring = tag === 'COACH' && !showFallback && imageAspect !== null
    ? referenceRingPosition(referenceLandmarks ?? null, joint ?? null, referenceSide ?? null, container, imageAspect, crop) : null;
  const cropped = crop !== null && imageAspect !== null && container.width > 0;
  const boxStyle = fixedSize
    ? [styles.still, styles.stillFixed, fixedSize]
    : [styles.still, styles.stillFlex, size === 'featured' && styles.stillFeatured, { aspectRatio: aspect }];
  return (
    <View testID={`still-${tag}`} style={boxStyle} onLayout={(e) => setContainer(e.nativeEvent.layout)}>
      {showFallback ? (
        <View style={styles.stillFallback}>
          <Text style={styles.stillFallbackText}>{uri ? "Still didn't load" : 'Not detected'}</Text>
        </View>
      ) : (
        <Image
          source={stillSource(uri)}
          accessibilityLabel={`${tag} phase frame`}
          style={cropped ? cropImageStyle(crop, container, imageAspect) : styles.stillImage}
          contentFit={cropped ? 'fill' : 'contain'}
          onError={() => setFailed(true)}
          onLoad={({ source }) => {
            const measured = stillAspect(source?.width, source?.height);
            if (measured !== null) {
              setLoadedImage({ uri, aspect: measured });
              onImageAspect?.(measured);
            }
          }}
        />
      )}
      {ring && (
        <View
          testID="reference-ring"
          pointerEvents="none"
          style={[styles.referenceRing, ring]}
        />
      )}
      <View style={styles.tag}>
        <Text style={styles.tagText}>{tag === 'YOU' ? 'You' : 'Reference'}</Text>
      </View>
    </View>
  );
}

const UNMEASURED_STILL = { width: 1, height: 1 };

const styles = StyleSheet.create({
  phaseBlock: { gap: spacing.md },
  phaseBlockWide: { width: '48%', flexGrow: 1 },
  phaseHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: spacing.sm },
  phaseTitle: { ...type.headline, fontSize: 19 },
  headline: { ...type.headline, fontSize: 17, color: colors.chalk },
  caption: { ...type.label, fontSize: 12, color: colors.slate },
  cue: { ...type.body, fontWeight: '600' },
  whyButton: { alignSelf: 'flex-start', minHeight: layout.minTouchTarget, justifyContent: 'center' },
  whyButtonText: { ...type.label, color: colors.accent },
  coaching: { gap: spacing.md },
  beat: { gap: 2 },
  beatLabel: { ...type.label, fontSize: 10, letterSpacing: 0.6, color: colors.slate },
  // Side by side at 390pt gives each still under 180pt of width, which is
  // why they read small - a joint position is not legible at that size. The
  // mirrored rings (Task 11) are what carry the comparison once stacked, by
  // putting the eye on the same landmark in both images.
  stillsRow: { flexDirection: 'column', gap: spacing.sm },
  stillsRowWide: { flexDirection: 'row' },
  still: { borderRadius: radii.still, overflow: 'hidden', backgroundColor: colors.ink },
  stillFlex: { flex: 1, maxHeight: 440 },
  stillFeatured: { maxHeight: 520 },
  // Sized by pairStillSize; flexShrink 0 so the row never renegotiates it.
  stillFixed: { flexGrow: 0, flexShrink: 0 },
  stillImage: { flex: 1 },
  referenceRing: {
    position: 'absolute',
    width: REFERENCE_RING_SIZE,
    height: REFERENCE_RING_SIZE,
    borderRadius: REFERENCE_RING_SIZE / 2,
    borderWidth: 3,
    // Accent, not the severity colour: this marks where the REFERENCE has
    // the joint, not how wrong the athlete's is. Yours versus the target,
    // in two colours that never mean the same thing.
    borderColor: colors.accent,
  },
  stillFallback: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: spacing.sm, minHeight: 110 },
  stillFallbackText: { ...type.label, color: colors.mutedOnInk, textAlign: 'center', fontSize: 12 },
  // Bottom corner: the top of a broadcast reference carries the network's
  // name graphic, and a tag laid over it read as one garbled caption.
  tag: { position: 'absolute', bottom: spacing.sm, left: spacing.sm, backgroundColor: colors.scrim, borderRadius: 6, paddingHorizontal: spacing.sm, paddingVertical: spacing.xs },
  tagText: { ...type.label, color: colors.onInk, fontSize: 11 },
  metrics: { gap: spacing.xs },
  unmeasuredText: { ...type.label, color: colors.slate, paddingVertical: spacing.sm },
  pendingRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, paddingVertical: spacing.sm },
  pendingText: { ...type.label, color: colors.slate },
});

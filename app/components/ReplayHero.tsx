import { Image } from 'expo-image';
import { useVideoPlayer, VideoView, type VideoPlayer, type VideoTrack } from 'expo-video';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { ghostPose, type Point2 } from 'pipeline';
import type { PhaseFeedback, ReferenceFrames, Severity, StillUrls } from '../lib/api';
import { containRect } from '../lib/ghostLayout';
import { phaseCue } from '../lib/phaseCue';
import { readReplay, type ReplayEntry } from '../lib/replayStore';
import { playbackStep } from '../lib/replayPlayback';
import { severityStyle } from '../lib/severityStyle';
import { FALLBACK_STILL_ASPECT, stillAspect } from '../lib/stillAspect';
import { stillSource } from '../lib/stillSource';
import { colors, layout, radii, spacing, type } from '../theme';
import GhostSkeleton from './GhostSkeleton';
import { skillLabel } from './SkillPicker';

/** Seconds between expo-video time updates: a 30 fps clip at 0.25x shows a
 * new frame every ~130 ms, so 50 ms lands the freeze within a frame of the
 * focus frame without flooding the JS thread. */
const TIME_UPDATE_INTERVAL_S = 0.05;
const MS_PER_S = 1000;
/** Same cap as a featured PhaseBlock still, so a portrait clip does not push
 * the cue and the button below the fold. */
const HERO_MAX_HEIGHT = 520;

type Side = 'left' | 'right' | null;
type Box = { width: number; height: number };
/** Everything GhostSkeleton needs except where to draw, which only the
 * frame knows once it has measured itself. */
type GhostLayer = { athlete: Point2[]; ghost: Point2[]; focusJoint: string | null; severityColor: string };
type FrameProps = { aspect: number | null; layer: GhostLayer | null; side: Side };

export interface ReplayHeroProps {
  attemptId: string;
  phaseOrder: string[];
  /** The phase to slow into and freeze on; null before any diffs exist, when
   * the clip plays through once and the first phase is selected. */
  focusPhase: string | null;
  feedback: Partial<Record<string, PhaseFeedback>> | undefined;
  athleteFrames: ReferenceFrames | null;
  referenceFrames: ReferenceFrames | null;
  athleteSide: Side;
  stillUrls: StillUrls | null;
  referenceStillUrls: StillUrls | null;
}

/**
 * The top of the results page: the athlete's own clip runs, slows into the
 * focus phase, freezes on it, and the reference's pose appears over their
 * body with the one cue for that phase. Without the local clip (another
 * device, pruned, failed to play) the same frame is shown as a still
 * flipbook, so the page never depends on the video being there.
 */
export default function ReplayHero(props: ReplayHeroProps) {
  const { attemptId, phaseOrder, focusPhase, feedback, stillUrls, referenceStillUrls, athleteSide } = props;
  const { replay, fallBackToStills } = useReplay(attemptId, focusPhase);
  const [pickedPhase, setPickedPhase] = useState<string | null>(null);
  const [frozen, setFrozen] = useState(false);
  const aspects = useAspects();
  const selected = pickedPhase ?? focusPhase ?? phaseOrder[0];
  const showFrame = frozen || !replay;
  const athleteAspect = aspects.athleteStill ?? (replay ? aspects.track : null);
  const layer = useGhostLayer(showFrame ? selected : null, props, athleteAspect, aspects.reference);
  const frame: FrameProps = { aspect: athleteAspect, layer, side: athleteSide };
  const onFrozen = useCallback(() => { setFrozen(true); setPickedPhase(null); }, []);
  const selectPhase = (phase: string) => {
    if (replay && replay.phaseSeekMs[phase] === undefined) {
      console.warn(`[ReplayHero] replay for ${attemptId} has no seek time for phase ${phase}; showing stills`);
      fallBackToStills();
    }
    setPickedPhase(phase);
    setFrozen(true);
  };
  const cue = showFrame ? phaseCue(feedback?.[selected]) : null;
  return (
    <View style={styles.hero}>
      {replay ? (
        <VideoReplay replay={replay} attemptId={attemptId} focusPhase={focusPhase} selectedPhase={selected} frozen={frozen} frame={frame}
          onFrozen={onFrozen} onRestart={() => { setFrozen(false); setPickedPhase(null); }} onTrackAspect={aspects.setTrack} onFailed={fallBackToStills} />
      ) : (
        <FlipbookReplay uri={stillAt(stillUrls, selected)} frame={frame} />
      )}
      <MeasureStill uri={firstStill(stillUrls, phaseOrder)} whose="athlete" attemptId={attemptId} onAspect={aspects.setAthleteStill} />
      <MeasureStill uri={firstStill(referenceStillUrls, phaseOrder)} whose="reference" attemptId={attemptId} onAspect={aspects.setReference} />
      <PhaseChips phases={phaseOrder} selected={selected} feedback={feedback} onSelect={selectPhase} />
      {cue && <Text style={styles.cue}>{cue}</Text>}
    </View>
  );
}

/** The replay entry if the video can be used for this attempt. A focus phase
 * with no seek time means the clip cannot be frozen on it, so the attempt is
 * flipbook-only rather than freezing somewhere wrong. */
function useReplay(attemptId: string, focusPhase: string | null) {
  const stored = useMemo(() => readReplay(attemptId), [attemptId]);
  const usable = useMemo(() => {
    if (!stored || focusPhase === null || stored.phaseSeekMs[focusPhase] !== undefined) return stored;
    console.warn(`[ReplayHero] replay for ${attemptId} has no seek time for focus phase ${focusPhase}; showing stills`);
    return null;
  }, [stored, focusPhase, attemptId]);
  const [failed, setFailed] = useState(false);
  const fallBackToStills = useCallback(() => setFailed(true), []);
  return { replay: failed ? null : usable, fallBackToStills };
}

/** Image shapes, each measured once per attempt. Every still of one clip is
 * the same shape, so the first available still stands for all phases. */
function useAspects() {
  const [athleteStill, setAthleteStill] = useState<number | null>(null);
  const [track, setTrack] = useState<number | null>(null);
  const [reference, setReference] = useState<number | null>(null);
  return { athleteStill, setAthleteStill, track, setTrack, reference, setReference };
}

function useGhostLayer(phase: string | null, props: ReplayHeroProps, athleteAspect: number | null, referenceAspect: number | null): GhostLayer | null {
  const { athleteFrames, referenceFrames, attemptId, feedback } = props;
  // Memoised without `feedback`, whose identity changes on every poll, so a
  // missing torso is warned about once per input, not every two seconds.
  const ghost = useMemo(
    () => (phase === null ? null : ghostFor(phase, athleteFrames, referenceFrames, athleteAspect, referenceAspect, attemptId)),
    [phase, athleteFrames, referenceFrames, athleteAspect, referenceAspect, attemptId],
  );
  const athlete = phase === null ? undefined : athleteFrames?.frames[phase];
  if (!ghost || !athlete || phase === null) return null;
  const phaseFeedback = feedback?.[phase];
  return { athlete, ghost, focusJoint: phaseFeedback?.priorityJoint ?? null, severityColor: severityColor(phaseFeedback?.severity) };
}

function ghostFor(phase: string, athleteFrames: ReferenceFrames | null, referenceFrames: ReferenceFrames | null, athleteAspect: number | null, referenceAspect: number | null, attemptId: string): Point2[] | null {
  const you = athleteFrames?.frames[phase];
  const ref = referenceFrames?.frames[phase];
  // Frames or aspects still loading: nothing to explain yet.
  if (!you || !ref || athleteAspect === null || referenceAspect === null) return null;
  const ghost = ghostPose(you, athleteAspect, ref, referenceAspect, referenceFrames!.side !== athleteFrames!.side);
  if (!ghost) console.warn(`[ReplayHero] no ghost for ${attemptId} phase ${phase}: torso landmarks missing or degenerate`);
  return ghost;
}

/** Good phases carry no focus joint, so their colour is never drawn. */
function severityColor(severity: Severity | undefined): string {
  return severity === 'major' ? colors.flag : colors.flagMinor;
}

function stillAt(urls: StillUrls | null, phase: string): string | null {
  return urls?.[phase as keyof StillUrls] ?? null;
}

function firstStill(urls: StillUrls | null, phases: string[]): string | null {
  return phases.map((phase) => stillAt(urls, phase)).find((uri) => uri !== null) ?? null;
}

/** Loads a still invisibly only to read its pixel size. */
function MeasureStill({ uri, whose, attemptId, onAspect }: { uri: string | null; whose: 'athlete' | 'reference'; attemptId: string; onAspect: (aspect: number) => void }) {
  useEffect(() => {
    if (!uri) console.warn(`[ReplayHero] no ${whose} still to measure for ${attemptId}; the ghost cannot be placed until one exists`);
  }, [uri, whose, attemptId]);
  if (!uri) return null;
  const measure = ({ source }: { source?: { width?: number; height?: number } }) => {
    const measured = stillAspect(source?.width, source?.height);
    if (measured === null) console.warn(`[ReplayHero] ${whose} still ${uri} reported no usable size (${source?.width}x${source?.height}); no ghost from it`);
    else onAspect(measured);
  };
  return (
    <Image
      source={stillSource(uri)} style={styles.measure} accessibilityElementsHidden importantForAccessibility="no-hide-descendants"
      onLoad={measure}
      onError={() => console.warn(`[ReplayHero] could not measure ${whose} still ${uri}; the ghost waits for another aspect source`)}
    />
  );
}

/** The athlete's frame, `contain`-fitted, with the ghost drawn on the exact
 * rectangle the image or video paints (not the letterbox bars). */
function HeroFrame({ aspect, layer, side, children, controls }: FrameProps & { children: ReactNode; controls?: ReactNode }) {
  const [box, setBox] = useState<Box | null>(null);
  const rect = box && box.width > 0 && box.height > 0 && aspect !== null ? containRect(box, aspect) : null;
  return (
    <View testID="replay-frame" style={[styles.frame, { aspectRatio: aspect ?? FALLBACK_STILL_ASPECT }]} onLayout={(e) => setBox(e.nativeEvent.layout)}>
      {children}
      {layer && rect && <GhostSkeleton {...layer} rect={rect} side={side} />}
      {controls}
    </View>
  );
}

function VideoReplay({ replay, attemptId, focusPhase, selectedPhase, frozen, frame, onFrozen, onRestart, onTrackAspect, onFailed }: {
  replay: ReplayEntry; attemptId: string; focusPhase: string | null; selectedPhase: string; frozen: boolean; frame: FrameProps;
  onFrozen: () => void; onRestart: () => void; onTrackAspect: (aspect: number) => void; onFailed: () => void;
}) {
  const player = useVideoPlayer(replay.videoUri, (p) => {
    p.muted = true;
    p.timeUpdateEventInterval = TIME_UPDATE_INTERVAL_S;
    p.play();
  });
  const focusMs = focusPhase === null ? null : replay.phaseSeekMs[focusPhase] ?? null;
  useSlowIntoFocus(player, focusMs, frozen, onFrozen);
  usePlayerHealth(player, attemptId, onTrackAspect, onFailed);
  useHoldFrame(player, frozen ? replay.phaseSeekMs[selectedPhase] ?? null : null);
  const restart = () => {
    player.currentTime = 0;
    player.playbackRate = 1;
    player.play();
    onRestart();
  };
  const controls = (
    <Pressable accessibilityRole="button" onPress={restart} style={styles.replayButton}>
      <Text style={styles.replayText}>Replay</Text>
    </Pressable>
  );
  return (
    <HeroFrame {...frame} layer={frozen ? frame.layer : null} controls={controls}>
      <VideoView player={player} style={styles.fill} contentFit="contain" nativeControls={false} />
    </HeroFrame>
  );
}

/** Full speed, then slow motion, then a freeze on the focus frame. Without a
 * focus phase there is nothing to slow into and the clip plays through. */
function useSlowIntoFocus(player: VideoPlayer, focusMs: number | null, frozen: boolean, onFrozen: () => void) {
  // Refs so the listener reads the latest values without resubscribing.
  const frozenRef = useRef(frozen);
  frozenRef.current = frozen;
  const onFrozenRef = useRef(onFrozen);
  onFrozenRef.current = onFrozen;
  useEffect(() => {
    if (focusMs === null) return;
    // Coaching can land (via polling) after a few-second clip has already
    // played past the focus frame; with no listener then, nothing would ever
    // freeze. Catch up by freezing now instead of waiting for a Replay tap.
    if (!frozenRef.current && player.currentTime * MS_PER_S >= focusMs) freezeOnFocus();
    const subscription = player.addListener('timeUpdate', ({ currentTime }) => {
      // A chip can seek past the focus frame while paused; that update must
      // not snap the frame back to the focus.
      if (frozenRef.current) return;
      const step = playbackStep(currentTime * MS_PER_S, focusMs);
      player.playbackRate = step.rate;
      if (step.freeze) freezeOnFocus();
    });
    return () => subscription.remove();
    function freezeOnFocus() {
      player.pause();
      player.currentTime = focusMs! / MS_PER_S;
      frozenRef.current = true;
      onFrozenRef.current();
    }
  }, [player, focusMs]);
}

/** Pause on a phase's frame whenever one is being held. */
function useHoldFrame(player: VideoPlayer, seekMs: number | null) {
  useEffect(() => {
    if (seekMs === null) return;
    player.pause();
    player.currentTime = seekMs / MS_PER_S;
  }, [player, seekMs]);
}

function usePlayerHealth(player: VideoPlayer, attemptId: string, onTrackAspect: (aspect: number) => void, onFailed: () => void) {
  useEffect(() => {
    // Only a fallback: the athlete still's measured aspect wins when it has
    // loaded. On iOS a portrait recording's track size can be reported
    // pre-rotation (landscape), which would misplace the ghost; the still is
    // rendered upright, so it is the trustworthy source.
    const report = (track: VideoTrack | null | undefined) => {
      const aspect = stillAspect(track?.size?.width, track?.size?.height);
      if (aspect !== null) onTrackAspect(aspect);
    };
    report(player.videoTrack);
    const trackSubscription = player.addListener('videoTrackChange', ({ videoTrack }) => report(videoTrack));
    const statusSubscription = player.addListener('statusChange', ({ status, error }) => {
      if (status !== 'error') return;
      console.error('[ReplayHero] video failed for', attemptId, error);
      onFailed();
    });
    return () => { trackSubscription.remove(); statusSubscription.remove(); };
  }, [player, attemptId, onTrackAspect, onFailed]);
}

function FlipbookReplay({ uri, frame }: { uri: string | null; frame: FrameProps }) {
  const [failedUri, setFailedUri] = useState<string | null>(null);
  const showing = uri !== null && failedUri !== uri;
  return (
    <HeroFrame {...frame} layer={showing ? frame.layer : null}>
      {showing ? (
        <Image
          source={stillSource(uri)} accessibilityLabel="YOU phase frame" style={styles.fill} contentFit="contain"
          onError={() => { console.warn(`[ReplayHero] still did not load: ${uri}`); setFailedUri(uri); }}
        />
      ) : (
        <View style={styles.missing}>
          <Text style={styles.missingText}>{uri ? "Still didn't load" : 'Not detected'}</Text>
        </View>
      )}
    </HeroFrame>
  );
}

function PhaseChips({ phases, selected, feedback, onSelect }: {
  phases: string[]; selected: string; feedback: Partial<Record<string, PhaseFeedback>> | undefined; onSelect: (phase: string) => void;
}) {
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chips}>
      {phases.map((phase) => {
        const severity = feedback?.[phase]?.severity;
        // No feedback yet: the chip is pending, not "on reference".
        const tone = severity ? severityStyle(severity) : null;
        const isSelected = phase === selected;
        // `aria-selected` as well: react-native-web 0.21 drops
        // accessibilityState, so without it `expo start --web` loses the state.
        return (
          <Pressable
            key={phase} testID="phase-chip" accessibilityRole="button" accessibilityState={{ selected: isSelected }} aria-selected={isSelected} onPress={() => onSelect(phase)}
            style={[styles.chip, { backgroundColor: tone?.background ?? colors.panel }, isSelected && styles.chipSelected]}
          >
            <Text style={[styles.chipText, { color: tone?.color ?? colors.slate }]}>{skillLabel(phase)}</Text>
          </Pressable>
        );
      })}
    </ScrollView>
  );
}

const REPLAY_BUTTON_INSET = spacing.md;

const styles = StyleSheet.create({
  hero: { gap: spacing.md },
  frame: { width: '100%', maxHeight: HERO_MAX_HEIGHT, borderRadius: radii.still, overflow: 'hidden', backgroundColor: colors.ink },
  fill: { flex: 1 },
  measure: { position: 'absolute', width: 1, height: 1, opacity: 0 },
  missing: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  missingText: { ...type.label, color: colors.mutedOnInk },
  replayButton: {
    position: 'absolute', right: REPLAY_BUTTON_INSET, bottom: REPLAY_BUTTON_INSET, minHeight: layout.minTouchTarget,
    paddingHorizontal: spacing.lg, borderRadius: radii.chip, backgroundColor: colors.scrim, justifyContent: 'center',
  },
  replayText: { ...type.label, color: colors.onInk },
  chips: { gap: spacing.sm },
  chip: {
    minHeight: layout.minTouchTarget, paddingHorizontal: spacing.lg, borderRadius: radii.chip, justifyContent: 'center',
    borderWidth: 2, borderColor: 'transparent',
  },
  chipSelected: { borderColor: colors.chalk },
  chipText: { ...type.label },
  cue: { ...type.headline, fontSize: 19, lineHeight: 25 },
});

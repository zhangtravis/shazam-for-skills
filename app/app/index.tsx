import { uploadCleanStills } from '../lib/cleanStills';
import { CameraView, useCameraPermissions, type CameraType } from 'expo-camera';
import * as ImagePicker from 'expo-image-picker';
import { router } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useVideoPlayer, VideoView } from 'expo-video';
import { useCallback, useEffect, useRef, useState } from 'react';
import { AccessibilityInfo, ActivityIndicator, Animated, Modal, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useFocusEffect } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { stillSeekMs, type AttemptAnalysis, type FrameLandmarks, type Phase } from 'pipeline';
import CaptureGuide from '../components/CaptureGuide';
import SkillPicker, { skillLabel } from '../components/SkillPicker';
import { createAttempt, getStillUploadUrls, getReferenceBand, getSkillContent, listSkills, submitOnDeviceExtraction } from '../lib/api';
import { extensionOf } from '../lib/attemptPaths';
import { MAX_ATTEMPT_DURATION_SECONDS, tooLongMessage } from '../lib/clipDuration';
import { browsingSkill, resolveInitialSkill, storeSkill } from '../lib/skillPreference';
import { AUTO_SKILL, decideSkill } from '../lib/skillDetection';
import { persistRecordingLocally } from '../lib/localVideoStorage';
import { requestErrorMessage } from '../lib/processingError';
import { appUpdateRequiredMessage } from '../lib/appUpdateRequired';
import { analyzeExtraction, extractOnDevice, extractPhaseStills } from '../lib/onDeviceExtraction';
import { renderPhaseOverlays } from '../lib/overlayRender';
import { resolvePass1Inputs, savePendingStills, type PendingPhase } from '../lib/pendingStills';
import { uploadFile } from '../lib/upload';
import { saveReplay } from '../lib/replayStore';
import { colors, layout, radii, spacing, type } from '../theme';

// Capture, preview and processing share one full-screen media surface.
const TICK_MS = 100;
/** Only the INITIAL selection on a device that has never picked one - not a
 * binding. The real value is `skill` state below: chosen in the picker on the
 * preview stage, remembered across launches, and reconciled against whatever
 * `GET /v1/skills` actually serves. */
const DEFAULT_SKILL_ID = 'basketball-free-throw';

const RECORD_ERROR = 'Couldn\'t record. Try again.';
const CAMERA_DENIED_ERROR = "Camera's off. Allow camera access in Settings to record your movement.";
const LIBRARY_DENIED_ERROR = "Can't reach your library. Allow photo access in Settings to pick a clip.";
const LIBRARY_ERROR = "Couldn't open your library. Try again.";
const UPLOAD_ERROR = "Couldn't upload your attempt. Check your connection and try again.";

function formatTimecode(ms: number): string {
  const totalTenths = Math.floor(ms / 100);
  const minutes = Math.floor(totalTenths / 600);
  const seconds = Math.floor((totalTenths % 600) / 10);
  const tenths = totalTenths % 10;
  return `REC ${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}.${tenths}`;
}

type Stage = 'camera' | 'preview' | 'analyzing' | 'uploading';

/**
 * What survives a failed `uploadAndProcess` call across a manual retry.
 * Deliberately narrow: only the steps that are either SLOW (on-device
 * extraction, minutes of CPU) or NOT SAFE to repeat (`createAttempt`/
 * `submitOnDeviceExtraction` each mint a real server-side row - calling
 * either twice for the same attempt leaves an orphan or a second, unlinked
 * `pose_extractions` row outside hosted mode's own idempotency check) are
 * cached here. Everything else in the pipeline - grabbing fresh phase
 * stills from the still-local video, drawing the overlay, uploading a
 * still to its signed URL - is fast, on-device or naturally idempotent
 * (re-PUTting to the same URL just overwrites the same object), so it is
 * simpler and safer to let those re-run on every attempt than to also
 * checkpoint file paths that a previous run may have already moved.
 */
interface AttemptCheckpoint {
  videoUri: string;
  /** The skill this clip is being analysed as - detected or answered, never
   * re-decided on a retry (asking twice for the same clip is a bug). */
  skill?: string;
  frames?: FrameLandmarks[];
  analysis?: AttemptAnalysis;
  attemptId?: string;
  extractionId?: string;
  stillUploadUrls?: Record<Phase, string>;
}

/** The one place that decides "same clip, keep what we have" vs "different
 * clip, start clean" - a retake or a fresh library pick must never inherit
 * another clip's cached attemptId. */
function attemptCheckpointFor(current: AttemptCheckpoint, videoUri: string): AttemptCheckpoint {
  return current.videoUri === videoUri ? current : { videoUri };
}

export default function RecordScreen() {
  const [cameraPermission, requestCameraPermission] = useCameraPermissions();
  const [cameraFacing, setCameraFacing] = useState<CameraType>('back');
  const [screenFocused, setScreenFocused] = useState(true);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [isRecording, setIsRecording] = useState(false);
  const [elapsedMs, setElapsedMs] = useState(0);
  const [reducedMotion, setReducedMotion] = useState(false);
  const [guideOpen, setGuideOpen] = useState(false);
  const [stage, setStage] = useState<Stage>('camera');
  const [videoUri, setVideoUri] = useState<string | null>(null);
  const [uploadPct, setUploadPct] = useState(0);
  const [analyzePct, setAnalyzePct] = useState(0);
  // Non-null while the app is waiting for the athlete to say which skill this
  // clip is - only ever set when detection could not decide on its own.
  const [skillChoices, setSkillChoices] = useState<string[] | null>(null);
  // Starts on auto-detect every launch: the app works out what the clip is
  // from the clip itself (app/lib/skillDetection.ts). A remembered choice is
  // exactly what made a golf swing come back scored as a free throw.
  const [skill, setSkill] = useState<string>(AUTO_SKILL);

  const insets = useSafeAreaInsets();
  const cameraRef = useRef<CameraView>(null);
  const intervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const pulseAnim = useRef(new Animated.Value(1)).current;

  const isFocusedRef = useRef(true);
  const isRecordingRef = useRef(false);
  const cancelledByBlurRef = useRef(false);
  const startingRef = useRef(false);
  // What `uploadAndProcess` has already finished for THIS clip, so a retry
  // after a failed network step resumes from there instead of re-running
  // minutes of on-device MediaPipe extraction (`analyzeOnDevice`) or minting
  // a second `video_clips` row (`createAttempt`) for the same attempt. Keyed
  // to `videoUri` so a genuinely new clip (retake, a fresh library pick)
  // starts clean rather than inheriting a stale attemptId - see
  // `attemptCheckpointFor` below for the one place that decides "same clip
  // or not". Not React state: nothing here should ever cause a re-render on
  // its own, only the `stage`/`*Pct` state already does that.
  const checkpointRef = useRef<AttemptCheckpoint>({ videoUri: '' });

  const player = useVideoPlayer(videoUri ?? null, (p) => {
    p.loop = true;
    p.muted = true;
    if (videoUri) p.play();
  });

  useEffect(() => {
    isRecordingRef.current = isRecording;
  }, [isRecording]);

  useFocusEffect(
    useCallback(() => {
      isFocusedRef.current = true;
      setScreenFocused(true);
      return () => {
        isFocusedRef.current = false;
        setScreenFocused(false);
        if (isRecordingRef.current) {
          cancelledByBlurRef.current = true;
          cameraRef.current?.stopRecording();
          if (intervalRef.current) {
            clearInterval(intervalRef.current);
            intervalRef.current = null;
          }
          setIsRecording(false);
          setElapsedMs(0);
        }
      };
    }, []),
  );

  useEffect(() => {
    if (cameraPermission?.status === 'undetermined') requestCameraPermission();
  }, [cameraPermission, requestCameraPermission]);

  // A stored skill can go stale: GET /v1/skills is
  // `SELECT DISTINCT skill FROM video_clips`, so a skill leaves that list when
  // its last clip does. Reconciling here means a stale choice is corrected
  // before the upload button can use it, rather than 404ing at
  // getReferenceBand. A failed fetch leaves the stored choice alone.
  useEffect(() => {
    let cancelled = false;
    listSkills()
      .then((available) => {
        // Auto-detect needs no reconciling; an explicit pick can go stale
        // (GET /v1/skills is `SELECT DISTINCT skill FROM video_clips`, so a
        // skill leaves that list when its last clip does) and is corrected
        // before the upload button can 404 on it.
        if (!cancelled) setSkill((current) => (current === AUTO_SKILL ? current : resolveInitialSkill(current, available, DEFAULT_SKILL_ID)));
      })
      .catch((err) => console.error('[record] listSkills failed, keeping the stored skill:', err));
    return () => {
      cancelled = true;
    };
  }, []);

  function chooseSkill(next: string) {
    setSkill(next);
  }

  /** Answers "which skill is this clip?" when detection could not, then
   * carries on exactly where `uploadAndProcess` left off - the extracted
   * frames are already cached against this clip. */
  function answerSkill(picked: string) {
    checkpointRef.current.skill = picked;
    storeSkill(picked);
    setSkillChoices(null);
    void uploadAndProcess();
  }

  useEffect(() => {
    let mounted = true;
    AccessibilityInfo.isReduceMotionEnabled().then((enabled) => {
      if (mounted) setReducedMotion(enabled);
    });
    const sub = AccessibilityInfo.addEventListener('reduceMotionChanged', setReducedMotion);
    return () => {
      mounted = false;
      sub.remove();
    };
  }, []);

  useEffect(() => {
    if (!isRecording || reducedMotion) {
      pulseAnim.setValue(1);
      return;
    }
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(pulseAnim, { toValue: 0.25, duration: 500, useNativeDriver: true }),
        Animated.timing(pulseAnim, { toValue: 1, duration: 500, useNativeDriver: true }),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [isRecording, reducedMotion, pulseAnim]);

  useEffect(() => () => {
    if (intervalRef.current) clearInterval(intervalRef.current);
  }, []);

  function flipCamera() {
    // The ref closes the gap before recording state reaches the disabled button.
    if (!cameraPermission?.granted || startingRef.current || isRecording) return;
    setCameraFacing((current) => current === 'back' ? 'front' : 'back');
  }

  async function toggleRecording() {
    if (isRecording) {
      cameraRef.current?.stopRecording();
      return;
    }
    if (!cameraPermission?.granted) {
      setErrorMessage(CAMERA_DENIED_ERROR);
      return;
    }
    if (!cameraRef.current || startingRef.current) return;
    startingRef.current = true;

    cancelledByBlurRef.current = false;
    setErrorMessage(null);
    setElapsedMs(0);
    setIsRecording(true);
    intervalRef.current = setInterval(() => {
      setElapsedMs((ms) => Math.min(ms + TICK_MS, MAX_ATTEMPT_DURATION_SECONDS * 1000));
    }, TICK_MS);

    try {
      const result = await cameraRef.current.recordAsync({ maxDuration: MAX_ATTEMPT_DURATION_SECONDS });
      if (intervalRef.current) {
        clearInterval(intervalRef.current);
        intervalRef.current = null;
      }
      setIsRecording(false);
      if (cancelledByBlurRef.current || !isFocusedRef.current) return;
      if (!result?.uri) {
        setErrorMessage(RECORD_ERROR);
        return;
      }
      // Not needed for pickFromLibrary below - a library-picked clip's
      // permanent home is already the user's Photos library, independent of
      // this app entirely. A fresh recording has no such home yet (expo-
      // camera writes it to a cache/tmp location) until this moves it there.
      setVideoUri(persistRecordingLocally(result.uri));
      setStage('preview');
    } catch (err) {
      console.error(err);
      if (intervalRef.current) {
        clearInterval(intervalRef.current);
        intervalRef.current = null;
      }
      setIsRecording(false);
      if (!cancelledByBlurRef.current && isFocusedRef.current) setErrorMessage(RECORD_ERROR);
    } finally {
      startingRef.current = false;
    }
  }

  async function pickFromLibrary() {
    if (isRecording) return;
    setErrorMessage(null);
    try {
      const permission = await ImagePicker.requestMediaLibraryPermissionsAsync();
      if (!permission.granted) {
        setErrorMessage(LIBRARY_DENIED_ERROR);
        return;
      }
      const result = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ['videos'],
        videoMaxDuration: MAX_ATTEMPT_DURATION_SECONDS,
        // Confirmed live: without this, a library-picked video comes back
        // at its ORIGINAL resolution/bitrate (videoExportPreset defaults to
        // Passthrough - "no compression at all"), unlike a fresh recording,
        // which CameraView already caps to 720p below. A full-quality
        // 30s clip from the Photos library can be several times the size of
        // an equivalent 720p recording - large enough to blow past the
        // native networking layer's own upload timeout regardless of real
        // connection speed, surfacing as "Network request timed out" with
        // no server-side cause (verified: the same signed URL accepted a
        // same-sized upload from a wired connection in ~10s). Matches the
        // camera path's own cap exactly (H.264 at 1280x720).
        videoExportPreset: ImagePicker.VideoExportPreset.H264_1280x720,
      });
      if (result.canceled || !result.assets?.[0]?.uri) return;
      const [asset] = result.assets;
      // `videoMaxDuration` above is a request iOS does not honour for a
      // library pick - it bounds recording inside the picker, nothing else -
      // so the asset's REAL duration is the only enforcement there is. A
      // full-length Photos clip otherwise runs minutes of on-device
      // extraction and then fails at the far end of the pipeline, as a body
      // the server refuses (see clipDuration.ts).
      const tooLong = tooLongMessage(asset.duration);
      if (tooLong) {
        setErrorMessage(tooLong);
        return;
      }
      setVideoUri(asset.uri);
      setStage('preview');
    } catch (err) {
      console.error(err);
      setErrorMessage(LIBRARY_ERROR);
    }
  }

  function retake() {
    setVideoUri(null);
    setStage('camera');
    setErrorMessage(null);
  }

  async function uploadAndProcess() {
    if (!videoUri) return;
    setErrorMessage(null);
    setUploadPct(0);
    // A retry after a failure resumes from whatever this clip already has
    // cached (attemptCheckpointFor resets to empty for a genuinely new
    // clip) - see AttemptCheckpoint's own doc comment for exactly what is
    // and is not kept across a retry, and why.
    const checkpoint = attemptCheckpointFor(checkpointRef.current, videoUri);
    checkpointRef.current = checkpoint;
    // Jump straight to the upload bar on a resumed retry: the slow part is
    // already done, and re-showing "Analyzing…" for a step that finished
    // minutes ago is how a resumed retry gets misread as starting over.
    setStage(checkpoint.analysis ? 'uploading' : 'analyzing');
    setAnalyzePct(checkpoint.analysis ? 1 : 0);
    try {
      let { frames, analysis } = checkpoint;
      if (!frames) {
        // ADR 0015: extract on-device FIRST, before anything ever touches the
        // network. Extraction needs no skill, which is what lets the app work
        // out WHICH skill from these same frames a moment later.
        frames = await extractOnDevice(videoUri, setAnalyzePct);
        checkpoint.frames = frames;
      }

      if (!checkpoint.skill) {
        const decision = await decideSkill(videoUri, frames, skill);
        if ('choices' in decision) {
          // Cannot tell (tennis, an unrecognised clip, no network): ask,
          // rather than analysing as whatever the picker happened to say.
          // The frames above are kept, so answering resumes from here.
          setSkillChoices(decision.choices);
          setStage('preview');
          return;
        }
        checkpoint.skill = decision.skill;
        storeSkill(decision.skill);
      }
      const clipSkill = checkpoint.skill;

      if (!analysis) {
        const [referenceBand, skillContent] = await Promise.all([getReferenceBand(clipSkill), getSkillContent(clipSkill)]);
        // `skillContent.definition` is what makes this analysis THIS skill's.
        // It used to be `undefined`, which falls back to pipeline's basketball-
        // shaped defaults - so every attempt, golf included, was measured as a
        // free throw.
        const result = analyzeExtraction(frames, referenceBand, skillContent.laterality, skillContent.definition);
        if (!result.valid) {
          setStage('preview');
          setErrorMessage(result.validity.message ?? UPLOAD_ERROR);
          return;
        }
        analysis = result;
        // Cached from here on: a later step failing (network, most likely)
        // must never cost this clip another multi-minute re-analysis.
        checkpoint.analysis = analysis;
        setStage('uploading');
      }

      let { attemptId, extractionId, stillUploadUrls } = checkpoint;
      if (!attemptId || !stillUploadUrls) {
        attemptId ??= (await createAttempt(clipSkill, extensionOf(videoUri))).attemptId;
        checkpoint.attemptId = attemptId;

        const submitResult = await submitOnDeviceExtraction(attemptId, clipSkill, frames);
        if (!submitResult.stillUploadUrls) {
          setStage('preview');
          setErrorMessage(submitResult.validity?.message ?? UPLOAD_ERROR);
          return;
        }
        extractionId = submitResult.extractionId;
        stillUploadUrls = submitResult.stillUploadUrls;
        checkpoint.extractionId = extractionId;
        checkpoint.stillUploadUrls = stillUploadUrls;
      }

      // Grabbed fresh every attempt, retry included: on-device, no network,
      // fast enough that checkpointing it would only add complexity for no
      // real saving (unlike `frames`/`analysis` above).
      const localStills = await extractPhaseStills(videoUri, frames, analysis.phases);

      // Index the local clip for the results replay. The same stillSeekMs as
      // the stills, so the frozen frame is the exact instant the still shows.
      saveReplay(attemptId, {
        videoUri,
        phaseSeekMs: Object.fromEntries(Object.entries(analysis.phases).map(([phase, frameIndex]) => [phase, stillSeekMs(frames, frameIndex)])),
      });

      // `stillUploadUrls`' keys (server, from the just-created extraction's
      // key_frames) and `analysis.phases`/`localStills`' keys (local, from
      // this device's own on-device analysis) SHOULD always agree, but
      // nothing enforces that at the type level - indexing the server's set
      // into the local maps for a phase the device never detected would
      // throw (`frames[undefined]`), turning a partial, recoverable mismatch
      // into a hard failure for the whole attempt. Intersect instead of
      // trusting either side alone, and say so if they ever actually differ.
      const serverPhases = Object.keys(stillUploadUrls) as Phase[];
      const phases = serverPhases.filter((phase) => phase in analysis!.phases && phase in localStills);
      if (phases.length !== serverPhases.length) {
        console.warn(
          `[record] ${attemptId}: server minted upload URLs for phases the on-device analysis does not have ` +
            `(server: ${serverPhases.join(',')}, local: ${Object.keys(analysis.phases).join(',')}); skipping the mismatched ones`,
        );
      }
      setStage('uploading');

      // Built once, before the move: `phaseInputs[phase].stillPath` points at
      // PoseExtractor's temp output, which savePendingStills is about to move
      // out from under it. Doubles as pass 1's fallback input for any phase
      // the save could not move (see resolvePass1Inputs below).
      const phaseInputs: Record<Phase, PendingPhase> = Object.fromEntries(
        phases.map((phase) => [phase, { stillPath: localStills[phase], landmarks: frames[analysis.phases[phase]].image! }]),
      );

      // Persist BEFORE rendering: these JPEGs are about to be moved out of
      // PoseExtractor's temp directory, and everything pass 2 needs - stills,
      // landmarks, side - has to survive this screen going away. NEVER
      // throws, but is not fire-and-forget either: it returns exactly what
      // it managed to persist, which pass 1 below renders from - see
      // pendingStills.ts's doc comment on why a swallowed failure here must
      // not also mean zero stills for pass 1.
      const savedPhases = savePendingStills(attemptId, {
        skill: clipSkill,
        extractionId: extractionId!,
        side: analysis.side,
        createdAt: Date.now(),
        phases: phaseInputs,
      });

      // Pass 1: the base skeleton, drawn here and uploaded as a finished PNG.
      // No attempt image round-trips through the server to get a skeleton on
      // it any more (issue #44) - which is also why the user sees this one
      // with no network round trip at all.
      //
      // Render from whatever savePendingStills actually persisted, falling
      // back to the pre-move `phaseInputs` entry (still at its original,
      // OS-reclaimable temp path) for any phase the save could not move - a
      // storage failure must cost only pass 2's restart-survival guarantee,
      // never pass 1 itself.
      const cleanUploads = await getStillUploadUrls(attemptId, true);
      await uploadCleanStills(resolvePass1Inputs(phases, savedPhases, phaseInputs), cleanUploads.cleanStillUploadUrls);
      const rendered = await renderPhaseOverlays(
        attemptId,
        resolvePass1Inputs(phases, savedPhases, phaseInputs),
        analysis.side,
        () => null,
      );

      let uploadedCount = 0;
      await Promise.all(
        phases.flatMap((phase) => {
          const localPath = rendered[phase];
          if (!localPath) return [];
          return [
            uploadFile(localPath, stillUploadUrls[phase], 'image/jpeg').then(() => {
              uploadedCount += 1;
              setUploadPct(uploadedCount / phases.length);
            }),
          ];
        }),
      );

      router.push({ pathname: '/session', params: { justSubmittedAttemptId: attemptId, skill: clipSkill } });
      // Reset for next time this screen is revisited. Clearing the
      // checkpoint too: a fully-succeeded attempt has nothing left to
      // resume, and holding onto a completed attemptId would let a future,
      // unrelated recording somehow reuse it if `videoUri` were ever
      // recycled by the OS (unlikely, but this costs nothing to rule out).
      checkpointRef.current = { videoUri: '' };
      setStage('camera');
      setVideoUri(null);
    } catch (err) {
      console.error(err);
      setStage('preview');
      // An app too old for the served skill comes first: "check your
      // connection" would send that person retrying forever, and only an app
      // update fixes it. Everything else falls through to the rate-limit copy
      // and then the generic upload failure.
      setErrorMessage(appUpdateRequiredMessage(err) ?? requestErrorMessage(err, UPLOAD_ERROR));
    }
  }

  const permissionsGranted = !!cameraPermission?.granted;
  const permissionsDenied = !permissionsGranted && cameraPermission?.status === 'denied';
  const progressPct = Math.min(100, (elapsedMs / (MAX_ATTEMPT_DURATION_SECONDS * 1000)) * 100);

  const reviewing = stage !== 'camera';
  const busy = stage === 'analyzing' || stage === 'uploading';
  const busyPct = Math.round((stage === 'analyzing' ? analyzePct : uploadPct) * 100);


  return (
    <View style={styles.immersive} testID="camera-screen">
      {/* Stack screens stay mounted on blur; release the override for Sessions. */}
      {screenFocused && <StatusBar style="light" />}
      <View style={StyleSheet.absoluteFill} testID="camera-background">
        {reviewing ? (
          videoUri && <VideoView player={player} style={styles.videoPreview} contentFit="contain" nativeControls={false} />
        ) : permissionsGranted && screenFocused ? (
          <CameraView ref={cameraRef} style={styles.viewfinder} facing={cameraFacing} mode="video" videoQuality="720p" mute />
        ) : (
          <View style={styles.deniedPanel}>
            <View style={styles.cameraSymbol}><View style={styles.cameraLens} /></View>
            <Text style={styles.permissionTitle}>{permissionsDenied ? 'Your camera is off' : 'Frame your movement'}</Text>
            <Text style={styles.deniedPanelText}>{permissionsDenied ? CAMERA_DENIED_ERROR : 'Allow camera access to record, or choose a clip from your library below.'}</Text>
            {!permissionsDenied && <Pressable accessibilityRole="button" style={styles.permissionButton} onPress={requestCameraPermission}><Text style={styles.permissionButtonText}>Enable camera</Text></Pressable>}
          </View>
        )}
        {!reviewing && permissionsGranted && <View style={[styles.frameGuide, { top: 150 + insets.top, bottom: 235 + insets.bottom }, { pointerEvents: 'none' }]}><View style={[styles.corner, styles.topLeft]} /><View style={[styles.corner, styles.topRight]} /><View style={[styles.corner, styles.bottomLeft]} /><View style={[styles.corner, styles.bottomRight]} /></View>}
        {!reviewing && permissionsGranted && <View style={[styles.cameraBadge, { bottom: 185 + insets.bottom }, { pointerEvents: 'none' }]}>
          {isRecording && <Animated.View style={[styles.recDot, { opacity: pulseAnim }]} />}
          <Text style={styles.cameraBadgeText}>{isRecording ? formatTimecode(elapsedMs) : 'Keep your movement in frame'}</Text>
        </View>}
      </View>
      <View style={[styles.cameraTop, { paddingTop: insets.top + spacing.md }]}>
        {/* The brand/Sessions row stays up through analyzing and uploading -
            nothing in uploadAndProcess is tied to this screen staying
            focused (it isn't cancelled on blur, and Stack keeps this screen
            mounted rather than tearing it down), so there is no real reason
            to trap someone here while their attempt finishes. Only the skill
            picker hides during busy: switching skills mid-upload cannot
            affect an attempt whose skill was already captured by closure
            when "Upload & process" was tapped, but letting someone tap it
            while it visibly does nothing is its own kind of confusing. */}
        {!isRecording && <View style={styles.cameraToolbar}>
          <Text style={styles.cameraBrand}>{reviewing ? 'Review your clip' : 'skill issue'}</Text>
          <Pressable accessibilityRole="button" style={styles.cameraPill} onPress={() => router.push({ pathname: '/session', params: { skill: browsingSkill(skill, AUTO_SKILL, DEFAULT_SKILL_ID) } })}>
            <Text style={styles.cameraControlText}>Sessions</Text>
          </Pressable>
        </View>}
        {!isRecording && !busy && <View style={styles.cameraToolbar}>
          <View style={styles.cameraSkill}><SkillPicker value={skill} onChange={chooseSkill} /></View>
          {!reviewing && <Pressable accessibilityRole="button" accessibilityLabel="Framing tips" style={styles.helpButton} onPress={() => setGuideOpen(true)}>
            <Text style={styles.helpText}>?</Text>
          </Pressable>}
        </View>}
      </View>
      {/* Asked only when detection could not decide: a tennis clip (the
          classifier reads the sport reliably and the stroke not at all -
          coach/src/classify.ts), something it does not recognise, or no
          network. One tap, and the clip is already extracted, so answering
          resumes immediately. */}
      <Modal visible={skillChoices !== null} transparent animationType="fade" onRequestClose={() => setSkillChoices(null)}>
        <View style={styles.choiceBackdrop}>
          <View style={styles.choiceSheet} accessibilityViewIsModal>
            <Text style={[type.headline, styles.choiceTitle]}>Which one was that?</Text>
            <Text style={styles.choiceSubtitle}>We couldn't tell from the clip.</Text>
            {(skillChoices ?? []).map((choice) => (
              <Pressable key={choice} accessibilityRole="button" style={styles.choiceOption} onPress={() => answerSkill(choice)}>
                <Text style={styles.choiceOptionText}>{skillLabel(choice)}</Text>
              </Pressable>
            ))}
            <Pressable accessibilityRole="button" style={styles.choiceCancel} onPress={() => setSkillChoices(null)}>
              <Text style={styles.choiceCancelText}>Not now</Text>
            </Pressable>
          </View>
        </View>
      </Modal>
      <View style={[styles.cameraBottom, { paddingBottom: insets.bottom + spacing.md }]}>
        {errorMessage && <View accessibilityRole="alert" style={styles.errorBanner}><Text style={styles.errorBannerText}>{errorMessage}</Text></View>}
        {isRecording && <View style={styles.progressTrack}><View style={[styles.progressFill, { width: `${progressPct}%` }]} /></View>}
        {reviewing ? (
          <View style={styles.reviewDock}>
            {busy ? (
              <View style={styles.processingStatus} accessibilityLiveRegion="polite">
                {/* One determinate bar per stage. Analyzing fills from the
                    native extractor's own frame count, so it moves once from
                    empty to full instead of looping - and an old native
                    build without progress events shows an honest empty track,
                    not an invented fill. */}
                <View
                  style={styles.progressTrack}
                  accessibilityRole="progressbar"
                  accessibilityLabel={stage === 'analyzing' ? 'Analyzing your form' : 'Upload progress'}
                  accessibilityValue={{ min: 0, max: 100, now: busyPct }}
                >
                  <View testID="processing-progress-fill" style={[styles.progressFill, { width: `${busyPct}%` }]} />
                </View>
                <Text style={styles.processingTitle}>{stage === 'analyzing' ? `Analyzing your form… ${busyPct}%` : `Uploading… ${busyPct}%`}</Text>
                <Text style={styles.reviewHint}>Feel free to check Sessions - this keeps going.</Text>
              </View>
            ) : (
              <>
                <Text style={styles.reviewHint}>Ready for a closer look?</Text>
                <View style={styles.previewControls}>
                  <Pressable accessibilityRole="button" style={styles.retakeButton} onPress={retake}><Text style={styles.retakeButtonText}>Retake</Text></Pressable>
                  <Pressable accessibilityRole="button" style={({ pressed }) => [styles.uploadButton, pressed && styles.pressed]} onPress={uploadAndProcess}><Text style={styles.uploadButtonText}>Upload & process</Text></Pressable>
                </View>
              </>
            )}
          </View>
        ) : <View style={styles.immersiveControls}>
          <Pressable accessibilityRole="button" style={[styles.galleryButton, isRecording && styles.disabled]} onPress={pickFromLibrary} disabled={isRecording}>
            <View style={styles.cameraLibraryIcon}><View style={styles.cameraLibraryPlay} /></View><Text style={styles.cameraControlText}>Library</Text>
          </Pressable>
          <View style={styles.recordControl}>
            <Pressable accessibilityRole="button" accessibilityLabel={isRecording ? 'Stop recording' : 'Start recording'} accessibilityState={{ disabled: !permissionsGranted }} disabled={!permissionsGranted}
              style={[styles.shutter, isRecording && styles.recordButtonRecording, !permissionsGranted && styles.disabled]} onPress={toggleRecording}>
              <View style={[styles.shutterInner, isRecording && styles.recordButtonInnerRecording]} />
            </Pressable>
            <Text style={styles.cameraControlText}>{isRecording ? 'Tap to finish' : 'Tap to record'}</Text>
          </View>
          <Pressable accessibilityRole="button" accessibilityLabel={`Switch to ${cameraFacing === 'back' ? 'front' : 'back'} camera`}
            accessibilityState={{ disabled: isRecording || !permissionsGranted }} disabled={isRecording || !permissionsGranted}
            style={[styles.galleryButton, (isRecording || !permissionsGranted) && styles.disabled]} onPress={flipCamera}>
            <Text style={styles.cameraFlipIcon}>⇄</Text><Text style={styles.galleryButtonText}>Flip camera</Text>
          </Pressable>
        </View>}
        <Text style={styles.cameraLimit}>{reviewing ? 'Your video stays on your device. Only key frames are shared.' : `${MAX_ATTEMPT_DURATION_SECONDS}s max · Video stays on your device`}</Text>
      </View>
      <Modal visible={guideOpen} transparent animationType="none" onRequestClose={() => setGuideOpen(false)}>
        <View style={styles.helpBackdrop}>
          <Pressable accessibilityRole="button" accessibilityLabel="Dismiss framing tips" style={StyleSheet.absoluteFill} onPress={() => setGuideOpen(false)} />
          <View style={styles.helpSheet} accessibilityViewIsModal>
            <ScrollView><CaptureGuide /><Text style={styles.privacyNote}>Your video stays on your device. Only key frames are shared for coaching.</Text></ScrollView>
            <Pressable accessibilityRole="button" style={styles.permissionButton} onPress={() => setGuideOpen(false)}><Text style={styles.permissionButtonText}>Got it</Text></Pressable>
          </View>
        </View>
      </Modal>
    </View>
  );

}

const styles = StyleSheet.create({
  choiceBackdrop: { flex: 1, backgroundColor: colors.scrim, justifyContent: 'center', padding: layout.screenGutter },
  choiceSheet: { width: '100%', maxWidth: 480, alignSelf: 'center', backgroundColor: colors.panel, borderRadius: radii.card, padding: spacing.xl, gap: spacing.sm },
  choiceTitle: { marginBottom: spacing.xs },
  choiceSubtitle: { ...type.body, fontSize: 14, color: colors.slate, marginBottom: spacing.md },
  choiceOption: { padding: spacing.lg, minHeight: layout.buttonHeight, borderRadius: radii.button, backgroundColor: colors.accentSoft, justifyContent: 'center' },
  choiceOptionText: { ...type.body, color: colors.accent, fontWeight: '600' },
  choiceCancel: { minHeight: layout.minTouchTarget, justifyContent: 'center', alignItems: 'center', marginTop: spacing.sm },
  choiceCancelText: { ...type.body, color: colors.slate },

  // Opaque surfaces guarantee readable controls regardless of live footage or appearance.
  immersive: { flex: 1, backgroundColor: colors.ink },
  cameraTop: { paddingHorizontal: spacing.lg, gap: spacing.md },
  cameraToolbar: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: spacing.md },
  cameraBrand: { ...type.headline, fontSize: 20, color: colors.onInk, backgroundColor: colors.ink, borderRadius: radii.chip, paddingHorizontal: spacing.md, paddingVertical: spacing.sm },
  cameraPill: { minHeight: 44, paddingHorizontal: spacing.lg, justifyContent: 'center', backgroundColor: colors.ink, borderRadius: radii.chip },
  cameraSkill: { flexShrink: 1 },
  helpButton: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.ink, borderRadius: 22 },
  helpText: { ...type.headline, color: colors.onInk },
  reviewDock: { width: '100%', maxWidth: 520, alignSelf: 'center', gap: spacing.md, paddingVertical: spacing.xl },
  processingStatus: { alignItems: 'center', gap: spacing.md },
  processingTitle: { ...type.headline, color: colors.onInk, textAlign: 'center' },
  reviewHint: { ...type.body, fontSize: 15, color: colors.onInk, textAlign: 'center' },
  cameraBottom: { marginTop: 'auto', paddingHorizontal: spacing.lg, backgroundColor: colors.scrim },
  immersiveControls: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-evenly', paddingTop: spacing.lg, paddingBottom: spacing.md, gap: spacing.sm },
  cameraControlText: { ...type.label, fontSize: 13, color: colors.onInk, textAlign: 'center' },
  cameraLimit: { ...type.label, fontSize: 11, color: colors.onInk, textAlign: 'center', fontWeight: '400' },
  shutter: { width: 84, height: 84, borderRadius: 42, borderWidth: 4, borderColor: colors.onInk, alignItems: 'center', justifyContent: 'center' },
  shutterInner: { width: 66, height: 66, borderRadius: 33, backgroundColor: colors.onInk },
  cameraLibraryIcon: { width: 28, height: 23, borderWidth: 1.5, borderColor: colors.onInk, borderRadius: 5, justifyContent: 'center', alignItems: 'center' },
  cameraLibraryPlay: { width: 0, height: 0, borderTopWidth: 5, borderBottomWidth: 5, borderLeftWidth: 7, borderTopColor: 'transparent', borderBottomColor: 'transparent', borderLeftColor: colors.onInk },
  cameraFlipIcon: { fontSize: 28, lineHeight: 28, color: colors.onInk },
  helpBackdrop: { flex: 1, backgroundColor: colors.scrim, justifyContent: 'center', padding: spacing.xl },
  helpSheet: { maxWidth: 480, maxHeight: '80%', width: '100%', alignSelf: 'center', backgroundColor: colors.panel, borderRadius: radii.card, padding: spacing.xl, gap: spacing.xl },
  viewfinder: { flex: 1 },
  // Explicit bounds prevent a browser video's intrinsic size from overflowing the screen.
  videoPreview: { width: '100%', height: '100%' },
  deniedPanel: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: spacing.lg, gap: spacing.md },
  permissionTitle: { ...type.headline, color: colors.onInk },
  deniedPanelText: { ...type.body, color: colors.mutedOnInk, fontSize: 14, lineHeight: 22, textAlign: 'center', maxWidth: 320 },
  permissionButton: { paddingHorizontal: spacing.lg, minHeight: layout.minTouchTarget, justifyContent: 'center', borderRadius: radii.button, backgroundColor: colors.panel },
  permissionButtonText: { ...type.label, color: colors.chalk },
  cameraSymbol: { width: 46, height: 34, borderWidth: 2, borderRadius: 8, borderColor: colors.mutedOnInk, alignItems: 'center', justifyContent: 'center', marginBottom: spacing.md },
  cameraLens: { width: 17, height: 17, borderRadius: 9, borderWidth: 2, borderColor: colors.mutedOnInk },
  frameGuide: { position: 'absolute', top: 36, left: 40, right: 40, bottom: 66 },
  corner: { position: 'absolute', width: 24, height: 24, borderColor: colors.onInk, opacity: 0.6 },
  topLeft: { top: 0, left: 0, borderTopWidth: 2, borderLeftWidth: 2, borderTopLeftRadius: 8 },
  topRight: { top: 0, right: 0, borderTopWidth: 2, borderRightWidth: 2, borderTopRightRadius: 8 },
  bottomLeft: { bottom: 0, left: 0, borderBottomWidth: 2, borderLeftWidth: 2, borderBottomLeftRadius: 8 },
  bottomRight: { bottom: 0, right: 0, borderBottomWidth: 2, borderRightWidth: 2, borderBottomRightRadius: 8 },
  cameraBadge: { position: 'absolute', alignSelf: 'center', bottom: spacing.lg, flexDirection: 'row', alignItems: 'center', gap: spacing.sm, borderRadius: radii.chip, backgroundColor: colors.scrim, paddingHorizontal: spacing.md, paddingVertical: spacing.sm },
  cameraBadgeText: { ...type.label, color: colors.onInk, fontSize: 12 },
  recDot: { width: 8, height: 8, borderRadius: 4, backgroundColor: colors.telestrator },
  progressTrack: { height: 4, backgroundColor: colors.line, marginTop: spacing.sm, overflow: 'hidden', borderRadius: 2 },
  progressFill: { height: '100%', backgroundColor: colors.accent },
  errorBanner: { backgroundColor: colors.flagSoft, borderRadius: radii.button, margin: spacing.sm, padding: spacing.md },
  errorBannerText: { ...type.body, fontSize: 14, color: colors.flag },
  recordControl: { alignItems: 'center', gap: spacing.sm },
  recordButtonRecording: { borderColor: colors.flag },
  recordButtonInnerRecording: { width: 28, height: 28, borderRadius: 7, backgroundColor: colors.flag },
  galleryButton: { width: 85, minHeight: layout.minTouchTarget, alignItems: 'center', justifyContent: 'center', gap: spacing.sm },
  galleryButtonText: { ...type.label, fontSize: 12, color: colors.onInk },
  previewControls: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.md },
  retakeButton: { flex: 1, minWidth: 100, padding: spacing.md, backgroundColor: colors.ink, minHeight: layout.buttonHeight, borderRadius: radii.button, borderWidth: 1, borderColor: colors.line, alignItems: 'center', justifyContent: 'center' },
  retakeButtonText: { ...type.label, fontSize: 15, color: colors.onInk },
  uploadButton: { flex: 2, minWidth: 150, padding: spacing.md, minHeight: layout.buttonHeight, borderRadius: radii.button, backgroundColor: colors.onInk, alignItems: 'center', justifyContent: 'center' },
  uploadButtonText: { ...type.label, fontSize: 15, color: colors.ink },
  privacyNote: { ...type.label, fontWeight: '400', fontSize: 12, lineHeight: 19, textAlign: 'center', paddingHorizontal: spacing.lg },
  pressed: { opacity: 0.8 },
  disabled: { opacity: 0.45 },
});

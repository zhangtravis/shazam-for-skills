import { CameraView, useCameraPermissions, type CameraType } from 'expo-camera';
import * as ImagePicker from 'expo-image-picker';
import { router } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useVideoPlayer, VideoView } from 'expo-video';
import { useCallback, useEffect, useRef, useState } from 'react';
import { AccessibilityInfo, ActivityIndicator, Animated, Easing, Modal, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useFocusEffect } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { Phase } from 'pipeline';
import CaptureGuide from '../components/CaptureGuide';
import SkillPicker from '../components/SkillPicker';
import { createAttempt, getReferenceBand, getSkillContent, listSkills, submitOnDeviceExtraction } from '../lib/api';
import { extensionOf } from '../lib/attemptPaths';
import { MAX_ATTEMPT_DURATION_SECONDS, tooLongMessage } from '../lib/clipDuration';
import { readStoredSkill, resolveInitialSkill, storeSkill } from '../lib/skillPreference';
import { persistRecordingLocally } from '../lib/localVideoStorage';
import { analyzeOnDevice, extractPhaseStills } from '../lib/onDeviceExtraction';
import { renderPhaseOverlays } from '../lib/overlayRender';
import { resolvePass1Inputs, savePendingStills, type PendingPhase } from '../lib/pendingStills';
import { uploadFile } from '../lib/upload';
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
  // Seeded synchronously from disk rather than in an effect - expo-file-
  // system's API is sync, so there is no reason to render the wrong skill for
  // a frame and correct it afterwards.
  const [skill, setSkill] = useState(() => resolveInitialSkill(readStoredSkill(), [], DEFAULT_SKILL_ID));

  const insets = useSafeAreaInsets();
  const cameraRef = useRef<CameraView>(null);
  const intervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const pulseAnim = useRef(new Animated.Value(1)).current;
  const indeterminateAnim = useRef(new Animated.Value(0)).current;

  const isFocusedRef = useRef(true);
  const isRecordingRef = useRef(false);
  const cancelledByBlurRef = useRef(false);
  const startingRef = useRef(false);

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
        if (!cancelled) setSkill((current) => resolveInitialSkill(current, available, DEFAULT_SKILL_ID));
      })
      .catch((err) => console.error('[record] listSkills failed, keeping the stored skill:', err));
    return () => {
      cancelled = true;
    };
  }, []);

  function chooseSkill(next: string) {
    setSkill(next);
    storeSkill(next);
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

  // Drive the indeterminate progress bar during on-device analysis. The fill
  // enters from the left edge, travels to the right, and re-enters from the
  // left in a continuous loop - there is no progress signal from MediaPipe
  // extraction, so a determinate percentage would be invented. A bar claiming
  // progress before any network request is the lesson from a past server
  // failure that got misread as a stuck upload instead.
  useEffect(() => {
    if (stage !== 'analyzing' || reducedMotion) {
      indeterminateAnim.setValue(0);
      return;
    }
    const loop = Animated.loop(
      Animated.timing(indeterminateAnim, {
        toValue: 1,
        duration: 1500,
        easing: Easing.linear,
        useNativeDriver: true,
      }),
      { resetBeforeIteration: true },
    );
    loop.start();
    return () => loop.stop();
  }, [stage, reducedMotion, indeterminateAnim]);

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
    // 'analyzing', not 'uploading' - what happens first is minutes of
    // on-device MediaPipe inference over every frame, with nothing on the
    // network yet. Labelling that "Uploading… 0%" is how a server-side
    // failure got read as a stuck upload: the screen was already claiming to
    // upload before the first request was even made.
    setStage('analyzing');
    setErrorMessage(null);
    setUploadPct(0);
    try {
      // ADR 0015: extract + analyze on-device FIRST, before anything ever
      // touches the network. An invalid clip (no real shot detected) is
      // rejected instantly and locally - no attempt row, no upload, no
      // round trip.
      const [referenceBand, skillContent] = await Promise.all([getReferenceBand(skill), getSkillContent(skill)]);
      // `skillContent.definition` is what makes this analysis THIS skill's.
      // It used to be `undefined`, which falls back to pipeline's basketball-
      // shaped defaults - so every attempt, golf included, was measured as a
      // free throw. `analyzeOnDevice` now requires it.
      const { frames, analysis } = await analyzeOnDevice(videoUri, referenceBand, skillContent.laterality, skillContent.definition);

      if (!analysis.valid) {
        setStage('preview');
        setErrorMessage(analysis.validity.message ?? UPLOAD_ERROR);
        return;
      }

      const { attemptId } = await createAttempt(skill, extensionOf(videoUri));

      // Landmarks go up and the 4 phase stills get grabbed on-device
      // concurrently - the still extraction needs nothing submitExtraction's
      // response produces, only analysis.phases/fps, already in hand. The
      // video itself never uploads at all (ADR 0015): only these 4 small
      // stills leave the device.
      const [submitResult, localStills] = await Promise.all([
        submitOnDeviceExtraction(attemptId, skill, frames),
        extractPhaseStills(videoUri, analysis.phases, analysis.fps),
      ]);
      if (!submitResult.stillUploadUrls) {
        setStage('preview');
        setErrorMessage(submitResult.validity?.message ?? UPLOAD_ERROR);
        return;
      }
      const { stillUploadUrls } = submitResult;

      // `stillUploadUrls`' keys (server, from the just-created extraction's
      // key_frames) and `analysis.phases`/`localStills`' keys (local, from
      // this device's own on-device analysis) SHOULD always agree, but
      // nothing enforces that at the type level - indexing the server's set
      // into the local maps for a phase the device never detected would
      // throw (`frames[undefined]`), turning a partial, recoverable mismatch
      // into a hard failure for the whole attempt. Intersect instead of
      // trusting either side alone, and say so if they ever actually differ.
      const serverPhases = Object.keys(stillUploadUrls) as Phase[];
      const phases = serverPhases.filter((phase) => phase in analysis.phases && phase in localStills);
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
        skill,
        extractionId: submitResult.extractionId!,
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

      router.push({ pathname: '/session', params: { justSubmittedAttemptId: attemptId, skill } });
      // Reset for next time this screen is revisited.
      setStage('camera');
      setVideoUri(null);
    } catch (err) {
      console.error(err);
      setStage('preview');
      setErrorMessage(UPLOAD_ERROR);
    }
  }

  const permissionsGranted = !!cameraPermission?.granted;
  const permissionsDenied = !permissionsGranted && cameraPermission?.status === 'denied';
  const progressPct = Math.min(100, (elapsedMs / (MAX_ATTEMPT_DURATION_SECONDS * 1000)) * 100);

  const reviewing = stage !== 'camera';
  const busy = stage === 'analyzing' || stage === 'uploading';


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
        {!isRecording && !busy && <>
          <View style={styles.cameraToolbar}>
            <Text style={styles.cameraBrand}>{reviewing ? 'Review your clip' : 'skill issue'}</Text>
            <Pressable accessibilityRole="button" style={styles.cameraPill} onPress={() => router.push({ pathname: '/session', params: { skill } })}>
              <Text style={styles.cameraControlText}>Sessions</Text>
            </Pressable>
          </View>
          <View style={styles.cameraToolbar}>
            <View style={styles.cameraSkill}><SkillPicker value={skill} onChange={chooseSkill} /></View>
            {!reviewing && <Pressable accessibilityRole="button" accessibilityLabel="Framing tips" style={styles.helpButton} onPress={() => setGuideOpen(true)}>
              <Text style={styles.helpText}>?</Text>
            </Pressable>}
          </View>
        </>}
      </View>
      <View style={[styles.cameraBottom, { paddingBottom: insets.bottom + spacing.md }]}>
        {errorMessage && <View accessibilityRole="alert" style={styles.errorBanner}><Text style={styles.errorBannerText}>{errorMessage}</Text></View>}
        {isRecording && <View style={styles.progressTrack}><View style={[styles.progressFill, { width: `${progressPct}%` }]} /></View>}
        {reviewing ? (
          <View style={styles.reviewDock}>
            {busy ? (
              <View style={styles.processingStatus} accessibilityLiveRegion="polite">
                {stage === 'analyzing' ? (
                  <View
                    style={styles.progressTrack}
                    accessibilityRole="progressbar"
                    accessibilityLabel="Analyzing your form"
                  >
                    <Animated.View
                      style={[
                        styles.progressFillIndeterminate,
                        {
                          transform: [
                            {
                              translateX: indeterminateAnim.interpolate({
                                inputRange: [0, 1],
                                outputRange: [0, 180], // ~35% of typical track width on mobile
                              }),
                            },
                          ],
                        },
                      ]}
                    />
                  </View>
                ) : (
                  <View
                    style={styles.progressTrack}
                    accessibilityRole="progressbar"
                    accessibilityLabel="Upload progress"
                    accessibilityValue={{ min: 0, max: 100, now: Math.round(uploadPct * 100) }}
                  >
                    <View style={[styles.progressFill, { width: `${Math.round(uploadPct * 100)}%` }]} />
                  </View>
                )}
                <Text style={styles.processingTitle}>{stage === 'analyzing' ? 'Analyzing your form…' : `Uploading… ${Math.round(uploadPct * 100)}%`}</Text>
                <Text style={styles.reviewHint}>Keep this screen open.</Text>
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
  progressFillIndeterminate: { width: 180, height: '100%', backgroundColor: colors.accent },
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

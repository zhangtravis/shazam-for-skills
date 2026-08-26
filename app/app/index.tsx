import { CameraView, useCameraPermissions } from 'expo-camera';
import * as ImagePicker from 'expo-image-picker';
import { router } from 'expo-router';
import { useVideoPlayer, VideoView } from 'expo-video';
import { useCallback, useEffect, useRef, useState } from 'react';
import { AccessibilityInfo, ActivityIndicator, Animated, Pressable, StyleSheet, Text, View } from 'react-native';
import { useFocusEffect } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { Phase } from 'pipeline';
import { createAttempt, getReferenceBand, getSkillContent, submitAttempt, submitOnDeviceExtraction } from '../lib/api';
import { extensionOf } from '../lib/attemptPaths';
import { persistRecordingLocally } from '../lib/localVideoStorage';
import { analyzeOnDevice, extractPhaseStills } from '../lib/onDeviceExtraction';
import { uploadFile } from '../lib/upload';
import { colors, layout, radii, spacing, type } from '../theme';

// Record (home) screen - full-bleed live viewfinder, Snapchat grammar, zero
// chrome (shazam-planning/docs/ui-design.md §1). Recording/permission/blur
// handling ported near-verbatim from the archived hackathon app's Camera
// screen - it was already the best-built screen there (handles blur-mid-
// recording, double-tap re-entrancy, reduced-motion correctly). What's new
// here: no separate Confirm route - preview and "Upload & process" live on
// this same screen (this session's 2-screen flow, not the old 3-screen
// Camera->Confirm->Results one). Gallery pick reuses the same `preview`
// stage a recording lands on - it's a second way to populate `videoUri`,
// not a separate flow.
const MAX_DURATION_SECONDS = 20;
const TICK_MS = 100;
const SKILL_ID = 'basketball-free-throw'; // only skill with real data today - see app/lib/api.ts's listSkills for why this isn't hardcoded further up the stack

const RECORD_ERROR = 'Couldn\'t record. Try again.';
const CAMERA_DENIED_ERROR = "Camera's off. Allow camera access in Settings to film your shot.";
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

type Stage = 'camera' | 'preview' | 'uploading';

export default function RecordScreen() {
  const [cameraPermission, requestCameraPermission] = useCameraPermissions();
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [isRecording, setIsRecording] = useState(false);
  const [elapsedMs, setElapsedMs] = useState(0);
  const [reducedMotion, setReducedMotion] = useState(false);
  const [stage, setStage] = useState<Stage>('camera');
  const [videoUri, setVideoUri] = useState<string | null>(null);
  const [uploadPct, setUploadPct] = useState(0);

  const insets = useSafeAreaInsets();
  const cameraRef = useRef<CameraView>(null);
  const intervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const pulseAnim = useRef(new Animated.Value(1)).current;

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
      return () => {
        isFocusedRef.current = false;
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
      setElapsedMs((ms) => Math.min(ms + TICK_MS, MAX_DURATION_SECONDS * 1000));
    }, TICK_MS);

    try {
      const result = await cameraRef.current.recordAsync({ maxDuration: MAX_DURATION_SECONDS });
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
        videoMaxDuration: MAX_DURATION_SECONDS,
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
      setVideoUri(result.assets[0].uri);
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
    setStage('uploading');
    setErrorMessage(null);
    setUploadPct(0);
    try {
      // ADR 0015: extract + analyze on-device FIRST, before anything ever
      // touches the network. An invalid clip (no real shot detected) is
      // rejected instantly and locally - no attempt row, no upload, no
      // round trip.
      const [referenceBand, skillContent] = await Promise.all([getReferenceBand(SKILL_ID), getSkillContent(SKILL_ID)]);
      // Follow-up: `SkillContent` (app/lib/api.ts) doesn't carry
      // frameSignals/phases/metrics yet, only `laterality` - so there is no
      // skill definition to hand in here. Passing `undefined` falls back to
      // analyzeAttempt's pre-Task-5 defaults (basketball-shaped), same as
      // today. Widening `/v1/skills/:skill/content` to include those three
      // fields is what unblocks passing a real skill through here.
      const { frames, analysis } = await analyzeOnDevice(videoUri, referenceBand, skillContent.laterality, undefined);

      if (!analysis.valid) {
        setStage('preview');
        setErrorMessage(analysis.validity.message ?? UPLOAD_ERROR);
        return;
      }

      const { attemptId } = await createAttempt(SKILL_ID, extensionOf(videoUri));

      // Landmarks go up and the 4 phase stills get grabbed on-device
      // concurrently - the still extraction needs nothing submitExtraction's
      // response produces, only analysis.phases/fps, already in hand. The
      // video itself never uploads at all (ADR 0015): only these 4 small
      // stills leave the device.
      const [submitResult, localStills] = await Promise.all([
        submitOnDeviceExtraction(attemptId, SKILL_ID, frames),
        extractPhaseStills(videoUri, analysis.phases, analysis.fps),
      ]);
      if (!submitResult.stillUploadUrls) {
        setStage('preview');
        setErrorMessage(submitResult.validity?.message ?? UPLOAD_ERROR);
        return;
      }
      const { stillUploadUrls } = submitResult;

      const phases = Object.keys(stillUploadUrls) as Phase[];
      let uploadedCount = 0;
      await Promise.all(
        phases.map((phase) =>
          uploadFile(localStills[phase], stillUploadUrls[phase], 'image/jpeg').then(() => {
            uploadedCount += 1;
            setUploadPct(uploadedCount / phases.length);
          }),
        ),
      );
      await submitAttempt(attemptId);

      router.push({ pathname: '/session', params: { justSubmittedAttemptId: attemptId, skill: SKILL_ID } });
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
  const progressPct = Math.min(100, (elapsedMs / (MAX_DURATION_SECONDS * 1000)) * 100);

  if (stage === 'preview' || stage === 'uploading') {
    return (
      <View style={styles.container}>
        {videoUri && <VideoView player={player} style={styles.viewfinder} contentFit="cover" nativeControls={false} />}

        <View style={[styles.bottomBlock, { paddingBottom: insets.bottom + spacing.xl }]}>
          {errorMessage && (
            <View style={styles.errorBanner}>
              <Text style={styles.errorBannerText}>{errorMessage}</Text>
            </View>
          )}
          {stage === 'uploading' ? (
            <View style={styles.uploadingRow}>
              <ActivityIndicator color={colors.chalk} />
              <Text style={styles.uploadingText}>Uploading… {Math.round(uploadPct * 100)}%</Text>
            </View>
          ) : (
            <View style={styles.previewControls}>
              <Pressable style={styles.retakeButton} onPress={retake}>
                <Text style={styles.retakeButtonText}>Retake</Text>
              </Pressable>
              <Pressable style={styles.uploadButton} onPress={uploadAndProcess}>
                <Text style={styles.uploadButtonText}>Upload & process</Text>
              </Pressable>
            </View>
          )}
        </View>
      </View>
    );
  }

  return (
    <View style={styles.container}>
      {permissionsGranted ? (
        <CameraView ref={cameraRef} style={styles.viewfinder} facing="back" mode="video" videoQuality="720p" mute />
      ) : permissionsDenied ? (
        <View style={styles.deniedPanel}>
          <Text style={styles.deniedPanelText}>{CAMERA_DENIED_ERROR}</Text>
        </View>
      ) : (
        <View style={styles.viewfinder} />
      )}

      {isRecording && (
        <View style={[styles.chyron, { top: insets.top + spacing.xs }]}>
          <Animated.View style={[styles.recDot, { opacity: pulseAnim }]} />
          <Text style={styles.chyronText}>{formatTimecode(elapsedMs)}</Text>
        </View>
      )}

      <View style={styles.bottomBlock}>
        {isRecording && (
          <View style={styles.progressTrack}>
            <View style={[styles.progressFill, { width: `${progressPct}%` }]} />
          </View>
        )}
        {errorMessage && (
          <View style={styles.errorBanner}>
            <Text style={styles.errorBannerText}>{errorMessage}</Text>
          </View>
        )}
        <View style={styles.controls}>
          <Pressable style={styles.galleryButton} onPress={pickFromLibrary} disabled={isRecording}>
            <Text style={styles.galleryButtonText}>Library</Text>
          </Pressable>
          <Pressable style={[styles.recordButton, isRecording && styles.recordButtonRecording]} onPress={toggleRecording}>
            <View style={[styles.recordButtonInner, isRecording && styles.recordButtonInnerRecording]} />
          </Pressable>
          <View style={styles.galleryButtonSpacer} />
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.court },
  viewfinder: { flex: 1 },
  deniedPanel: { flex: 1, backgroundColor: colors.panel, alignItems: 'center', justifyContent: 'center', paddingHorizontal: layout.cardPadding },
  deniedPanelText: { ...type.body, color: colors.chalk, textAlign: 'center' },
  chyron: {
    position: 'absolute',
    alignSelf: 'center',
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    backgroundColor: colors.scrim,
    borderRadius: radii.chip,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.sm,
  },
  recDot: { width: 8, height: 8, borderRadius: 4, backgroundColor: colors.flag },
  chyronText: { ...type.data, color: colors.chalk },
  bottomBlock: { position: 'absolute', bottom: 48, left: 0, right: 0 },
  progressTrack: { height: 3, backgroundColor: colors.scrim, borderRadius: radii.chip, marginHorizontal: spacing.xl, marginBottom: spacing.md, overflow: 'hidden' },
  progressFill: { height: '100%', backgroundColor: colors.telestrator },
  errorBanner: { backgroundColor: colors.scrim, borderRadius: radii.card, marginHorizontal: spacing.xl, marginBottom: spacing.md, paddingHorizontal: spacing.lg, paddingVertical: spacing.sm },
  errorBannerText: { ...type.body, color: colors.flag, textAlign: 'center' },
  controls: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: spacing.xl },
  recordButton: { width: 76, height: 76, borderRadius: 38, borderWidth: 4, borderColor: colors.chalk, alignItems: 'center', justifyContent: 'center' },
  recordButtonRecording: { borderColor: colors.flag },
  recordButtonInner: { width: 60, height: 60, borderRadius: 30, backgroundColor: colors.chalk },
  recordButtonInnerRecording: { backgroundColor: colors.flag },
  // Fixed-width so the record button stays visually centered - a spacer of
  // the same width balances the gallery button on the opposite side.
  galleryButton: { width: 60, alignItems: 'center', justifyContent: 'center' },
  galleryButtonText: { ...type.data, fontSize: 12, color: colors.chalk },
  galleryButtonSpacer: { width: 60 },
  previewControls: { flexDirection: 'row', gap: spacing.md, paddingHorizontal: spacing.xl },
  retakeButton: { flex: 1, height: layout.buttonHeight, borderRadius: radii.button, borderWidth: 1, borderColor: colors.line, alignItems: 'center', justifyContent: 'center' },
  retakeButtonText: { ...type.headline, fontSize: 16, color: colors.chalk },
  uploadButton: { flex: 2, height: layout.buttonHeight, borderRadius: radii.button, backgroundColor: colors.telestrator, alignItems: 'center', justifyContent: 'center' },
  // colors.chalk, not court - see theme.ts's own comment on the light-theme
  // pivot: court used to be dark (worked as on-accent text by coincidence),
  // chalk is the token that's actually dark now.
  uploadButtonText: { ...type.headline, fontSize: 16, color: colors.chalk },
  uploadingRow: { flexDirection: 'row', gap: spacing.sm, alignItems: 'center', justifyContent: 'center' },
  uploadingText: { ...type.body, color: colors.chalk },
});

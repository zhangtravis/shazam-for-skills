import { NativeModule, requireNativeModule } from 'expo';

export type ExtractionDelegate = 'cpu' | 'gpu';

/** One `extract` call's progress. `fraction` is in [0, 1], rises at most once
 * per whole percent, and is exactly 1 only when extraction has finished. */
export type ExtractProgressEvent = { videoPath: string; fraction: number };

type PoseExtractorEvents = {
  onExtractProgress: (event: ExtractProgressEvent) => void;
};

declare class PoseExtractorModule extends NativeModule<PoseExtractorEvents> {
  /** Local path to the model bundled into the native module at build time
   * (see ios/Resources/README.md), or null if it wasn't staged before the
   * last build. Pass straight through to `extract`'s `modelPath`. */
  bundledModelPath(): string | null;

  /** Container-declared frame rate for a local video file - see
   * PoseExtractorModule.swift's own doc comment for why the app needs this
   * (no ffprobe on-device, unlike scripts/probeVideo.ts). */
  probeFps(videoPath: string): Promise<number>;
  probeVideo(videoPath: string): Promise<{ widthPx: number; heightPx: number; durationMs: number }>;
  exportForUpload(videoPath: string, maxLongEdgePx: number): Promise<string>;

  /** Runs the same MediaPipeTasksVision extraction
   * docs/ondevice-parity/ already validated, on a local video file. Returns
   * the raw JSON string in extract_poses.py's own shape - callers
   * `JSON.parse` it and hand `.results` to `pipeline`'s `FrameLandmarks[]`
   * consumers directly (see app/lib/onDeviceExtraction.ts).
   *
   * `numPoses` above 1 additionally carries EVERY detected person in each
   * frame's `poses`, for a video where the athlete is not alone - someone
   * filming at a gym, a team practice, a bystander walking behind. MediaPipe
   * returns one pose by default with no indication that anyone else was in
   * frame, so that default fails silently rather than loudly. Pick the
   * athlete out of the result with pipeline's `selectMovingTrack`. */
  extractMulti(videoPath: string, modelPath: string, fps: number, delegate: ExtractionDelegate, numPoses: number): Promise<string>;

  /** Stable original bridge for older JavaScript bundles. */
  extract(videoPath: string, modelPath: string, fps: number, delegate: ExtractionDelegate): Promise<string>;

  /** One JPEG per timestamp (ms into the clip), written locally and
   * returned as `file://` paths - never uploads or holds full-video data,
   * so only these few small stills need to leave the device (ADR 0015). */
  extractStills(videoPath: string, timestampsMs: number[]): Promise<string[]>;

  /** Draws `pipeline`'s overlay plan (JSON) onto a local image and writes a
   * PNG to `outPath`, returning that path. The native side is a dumb
   * rasterizer - all geometry comes from `buildOverlayPlan`, shared with the
   * node-canvas renderer that draws the reference stills these sit beside
   * (issue #44). */
  renderOverlay(imagePath: string, planJson: string, outPath: string): Promise<string>;
}

export default requireNativeModule<PoseExtractorModule>('PoseExtractor');

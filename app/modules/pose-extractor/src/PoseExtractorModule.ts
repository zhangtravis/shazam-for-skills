import { NativeModule, requireNativeModule } from 'expo';

export type ExtractionDelegate = 'cpu' | 'gpu';

declare class PoseExtractorModule extends NativeModule<{}> {
  /** Local path to the model bundled into the native module at build time
   * (see ios/Resources/README.md), or null if it wasn't staged before the
   * last build. Pass straight through to `extract`'s `modelPath`. */
  bundledModelPath(): string | null;

  /** Container-declared frame rate for a local video file - see
   * PoseExtractorModule.swift's own doc comment for why the app needs this
   * (no ffprobe on-device, unlike scripts/probeVideo.ts). */
  probeFps(videoPath: string): Promise<number>;

  /** Runs the same MediaPipeTasksVision extraction
   * docs/ondevice-parity/ already validated, on a local video file. Returns
   * the raw JSON string in extract_poses.py's own shape - callers
   * `JSON.parse` it and hand `.results` to `pipeline`'s `FrameLandmarks[]`
   * consumers directly (see app/lib/onDeviceExtraction.ts). */
  extract(videoPath: string, modelPath: string, fps: number, delegate: ExtractionDelegate): Promise<string>;
}

export default requireNativeModule<PoseExtractorModule>('PoseExtractor');

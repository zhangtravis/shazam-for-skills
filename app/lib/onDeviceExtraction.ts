// On-device extraction + analysis for a just-recorded/picked attempt - see
// docs/decisions/0015-on-device-ios-extraction.md. Wraps
// modules/pose-extractor (the official MediaPipeTasksVision SDK, via a real
// Expo Native Module) and calls `pipeline`'s `analyzeAttempt` directly in
// JS - the SAME shared package `mac-reference-harness`/the server both use,
// bundled into this app via app/metro.config.js's monorepo resolution.
//
// The server never trusts this function's `diffs`/`metrics` directly - see
// api/src/routes/attempts.ts's POST .../submit-extraction, which re-derives
// everything from the raw `landmarks` this function also returns. What this
// gives the app: an instant local validity check (no network round trip for
// "that wasn't a real shot") and a result to show immediately while the
// server-side copy confirms it in the background.
import { analyzeAttempt, type AttemptAnalysis, type FrameLandmarks, type InvalidAttempt, type LateralityConfig } from 'pipeline';
import PoseExtractor from '../modules/pose-extractor/src/PoseExtractorModule';
import type { ReferenceBand } from './api';

export interface OnDeviceResult {
  frames: FrameLandmarks[];
  analysis: AttemptAnalysis | InvalidAttempt;
}

/** Extracts + analyzes a local video URI on-device. `referenceBand` and
 * `laterality` come from the API (GET /v1/reference-band,
 * GET /v1/skills/:id/content) - fetched by the caller, not this function,
 * so it stays a pure "given everything it needs, do the work" unit.
 *
 * The model path comes from the native pod resource
 * (`PoseExtractorModule.bundledModelPath()`, staged via
 * modules/pose-extractor/ios/Resources/ - see that folder's README) rather
 * than a JS/expo-asset bundle - one canonical way to ship a static binary
 * resource, not two. A null return means Resources/ wasn't staged before
 * the last `pod install`, which is a real build-setup error worth throwing
 * on loudly rather than masking with a second, equally-unproven fallback
 * path this environment couldn't verify either (see ADR 0015's testing
 * notes on what was and wasn't confirmed against a real app build). */
export async function analyzeOnDevice(videoUri: string, referenceBand: ReferenceBand, laterality: LateralityConfig): Promise<OnDeviceResult> {
  const modelPath = PoseExtractor.bundledModelPath();
  if (!modelPath) {
    throw new Error('analyzeOnDevice: no bundled model - see modules/pose-extractor/ios/Resources/README.md');
  }
  const fps = await PoseExtractor.probeFps(videoUri);
  const json = await PoseExtractor.extract(videoUri, modelPath, fps, 'cpu'); // ADR 0015 decision #6 - GPU crashes in Simulator, unevaluated on a physical device yet
  const parsed = JSON.parse(json) as { results: FrameLandmarks[] };
  const analysis = analyzeAttempt(parsed.results, referenceBand.metrics, laterality);
  return { frames: parsed.results, analysis };
}

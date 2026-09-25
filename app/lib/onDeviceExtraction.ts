// On-device extraction + analysis for a just-recorded/picked attempt - see
// docs/decisions/0015-on-device-ios-extraction.md. Wraps
// modules/pose-extractor (the MediaPipeTasksVision SDK via an Expo Native
// Module) and calls the same `pipeline` package the server uses. This does
// NOT mean the app's local validity check and the server's re-derived one
// "can never mean something different by construction" - they can, and the
// gap is real: this file has no skill-registry access (Node-only, see the
// note on `analyzeOnDevice`'s `skill` param below), so the app calls
// `analyzeAttempt` with pipeline's PROTECTED_TEST_DEFAULT_* fallback, while
// `api/src/routes/attempts.ts` calls it with the real `loadSkill(skill)`.
// They currently agree only because pipeline's own tests
// (test/metrics.test.ts, features.test.ts, strategies.test.ts) assert the
// default arrays still match content/skills/basketball-free-throw.json - the
// same kind of drift-prone assertion the 2026-08-24 SESSION-NOTES entry
// describes going stale once already. Nothing enforces the app and server
// staying in sync beyond that test passing.
import { analyzeAttempt, findUnsupportedSkillFeatures, quantizeLandmarks, stillSeekMs, type AttemptAnalysis, type FrameLandmarks, type InvalidAttempt, type LateralityConfig, type Phase, type Phases, type SkillDefinition } from 'pipeline';
import PoseExtractor from '../modules/pose-extractor/src/PoseExtractorModule';
import type { ReferenceBand } from './api';
import { appUpdateRequiredError } from './appUpdateRequired';

export interface OnDeviceResult {
  frames: FrameLandmarks[];
  analysis: AttemptAnalysis | InvalidAttempt;
}

/** `referenceBand`/`laterality`/`skill` come from the API - fetched by the
 * caller, not here, so this stays a pure "given everything it needs, do the
 * work" unit. This file must NOT import `skill-registry` (Node-only, would
 * pull server code into the app bundle) - `skill` is only ever handed in by
 * the caller, never loaded here. The server never trusts the returned
 * `analysis` directly: it re-derives from `frames` itself (see
 * api/src/routes/attempts.ts's submit-extraction route) - this is what lets
 * the app show a result immediately without waiting on that round trip.
 *
 * `skill` is REQUIRED, unlike `analyzeAttempt`'s own optional fourth
 * parameter. That optionality exists for server-side callers and the golden
 * oracle, and passing `undefined` from here is what silently analyzed every
 * attempt - golf swings included - with pipeline's basketball-shaped
 * PROTECTED_TEST_DEFAULT_* arrays. It arrives from
 * `GET /v1/skills/:id/content`'s `definition`. */
export async function analyzeOnDevice(
  videoUri: string,
  referenceBand: ReferenceBand,
  laterality: LateralityConfig,
  skill: Pick<SkillDefinition, 'frameSignals' | 'phases' | 'metrics' | 'validity'>,
  onProgress?: (fraction: number) => void,
): Promise<OnDeviceResult> {
  // Checked BEFORE extraction whenever the skill is known up front, so an app
  // older than the skill definition fails in a second with "update the app"
  // rather than minutes later with pipeline's "unknown measurement function".
  // The detection path cannot do that - it does not know the skill until the
  // frames exist - so `analyzeExtraction` checks again for it.
  assertSkillSupported(skill, laterality);
  const frames = await extractOnDevice(videoUri, onProgress);
  return { frames, analysis: analyzeExtraction(frames, referenceBand, laterality, skill) };
}

/**
 * Landmarks only - no skill needed, because which skill this clip even IS
 * may not be known yet (app/lib/skillDetection.ts asks with a few of these
 * frames). Extraction is the slow half and is skill-independent, so it runs
 * first and its result is reused whatever the answer turns out to be.
 */
export async function extractOnDevice(videoUri: string, onProgress?: (fraction: number) => void): Promise<FrameLandmarks[]> {
  const modelPath = PoseExtractor.bundledModelPath();
  if (!modelPath) {
    throw new Error('extractOnDevice: no bundled model - see modules/pose-extractor/ios/Resources/README.md');
  }
  const fps = await PoseExtractor.probeFps(videoUri);
  const json = await extractWithProgress(videoUri, modelPath, fps, onProgress);
  // Keep the production single-person instrument. Requesting multiple poses
  // disables MediaPipe's landmark smoothing even when only one person appears;
  // IMG_1021 then fails phase detection (tennisExtractionRegression.test.ts).
  // Multi-person extraction remains available to supervised reference tooling.
  return quantizeLandmarks((JSON.parse(json) as { results: FrameLandmarks[] }).results);
}

/** The measuring half: this is what makes an analysis THIS skill's. `skill`
 * is REQUIRED, unlike `analyzeAttempt`'s own optional fourth parameter -
 * passing `undefined` falls back to pipeline's basketball-shaped
 * PROTECTED_TEST_DEFAULT_* arrays, which is what silently measured every
 * attempt, golf swings included, as a free throw. */
export function analyzeExtraction(
  frames: FrameLandmarks[],
  referenceBand: ReferenceBand,
  laterality: LateralityConfig,
  skill: Pick<SkillDefinition, 'frameSignals' | 'phases' | 'metrics' | 'validity'>,
): AttemptAnalysis | InvalidAttempt {
  assertSkillSupported(skill, laterality);
  return analyzeAttempt(frames, referenceBand.metrics, laterality, skill);
}

/** The two ways a skill definition can be unusable by THIS build, in one
 * place because both entry points have to refuse the same things.
 *
 * Missing entirely: the type stops a call site omitting it, this stops a
 * server that doesn't serve `definition` (an older api/, a hand-edited skill
 * file) reintroducing the basketball fallback at runtime, where it shows up
 * as wrong coaching rather than as an error.
 *
 * Present but ahead of us: the definition comes from the API, the pipeline
 * that runs it is frozen into this build. */
function assertSkillSupported(
  skill: Pick<SkillDefinition, 'frameSignals' | 'phases' | 'metrics' | 'validity'>,
  laterality: LateralityConfig,
): void {
  if (!skill) {
    throw new Error('analyzeExtraction: no skill definition - GET /v1/skills/:id/content must serve `definition`');
  }
  const unsupported = findUnsupportedSkillFeatures(skill, laterality);
  if (unsupported.length > 0) throw appUpdateRequiredError(unsupported);
}

/** `PoseExtractor.extract`, with its `onExtractProgress` events forwarded to
 * `onProgress` for this clip only. The listener is removed however the call
 * ends, so a failed extraction cannot leave one behind to fire into the next
 * attempt's bar. */
async function extractWithProgress(
  videoUri: string,
  modelPath: string,
  fps: number,
  onProgress: ((fraction: number) => void) | undefined,
): Promise<string> {
  let progressEvents = 0;
  const subscription = PoseExtractor.addListener('onExtractProgress', (event) => {
    if (event.videoPath !== videoUri) return;
    progressEvents += 1;
    onProgress?.(event.fraction);
  });
  try {
    const json = await PoseExtractor.extract(videoUri, modelPath, fps, 'cpu'); // ADR 0015 decision #6 - GPU crashes in Simulator, unevaluated on a physical device yet
    if (progressEvents === 0) {
      // Every build with the event reports at least its final 1, so silence
      // here means the installed native build predates it: the bar sat empty
      // the whole time. Worth saying, because a JS reload cannot fix it.
      console.warn('[analyzeOnDevice] no onExtractProgress events - this native build predates them; rebuild with EAS to show progress');
    }
    return json;
  } finally {
    subscription.remove();
  }
}

/** Grabs the key-frame stills a valid `analyzeOnDevice` result identified,
 * as local `file://` JPEGs - ADR 0015's "video stays local" path: only
 * these small images upload afterward, never the video itself. Keyed by
 * phase so the caller can pair each still with the matching upload URL.
 *
 * Takes the `frames` the analysis ran on, not an fps: `stillSeekMs`
 * (pipeline) reads each phase frame's OWN timestamp. Deriving the instant
 * from `phases[phase] / fps` instead is what put every still up to two
 * frames ahead of the skeleton drawn on it - `inferFpsFromFrames` reads
 * 30.303 for a 30fps clip, because timestamps are whole milliseconds, and
 * that 1% compounds with the frame index.
 *
 * The phase list is derived from `phases` itself, never hardcoded: `Phases`
 * is an index signature (`Record<string, number>`), so a phase name this
 * skill does not use types as `number` and reads back `undefined`, which
 * `stillSeekMs` rejects by name instead of sending `NaN` across the bridge. */
export async function extractPhaseStills(videoUri: string, frames: FrameLandmarks[], phases: Phases): Promise<Record<Phase, string>> {
  const phaseNames = Object.keys(phases);
  if (phaseNames.length === 0) {
    throw new Error('extractPhaseStills: no phases were resolved for this attempt - nothing to grab a still at');
  }
  const timestampsMs = phaseNames.map((phase) => stillSeekMs(frames, phases[phase]));
  const localPaths = await PoseExtractor.extractStills(videoUri, timestampsMs);
  return Object.fromEntries(phaseNames.map((phase, i) => [phase, localPaths[i]])) as Record<Phase, string>;
}

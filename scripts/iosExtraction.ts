// The production pose-extraction entrypoint (see
// docs/decisions/0015-on-device-ios-extraction.md) - video path in,
// FrameLandmarks[] out, orchestrating mac-reference-harness/ (an iOS
// Simulator app whose extraction code is sourced directly from
// app/modules/pose-extractor/ios/, not copied - see that harness's own
// project.yml) the way pythonExtraction.ts orchestrated extractor/'s Python
// subprocess before it. Slower per call than the old Python path (a full
// Xcode build + Simulator boot cycle, tens of seconds) - acceptable because
// reference ingestion is an occasional, human-supervised action (ADR 0011,
// docs/GENERATING-REFERENCE-CLIPS.md), not a hot path. User attempts don't
// go through this file at all; they call app/modules/pose-extractor
// directly, in-process, on the phone.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseExtractionOutputJson } from './extractionOutputJson';
import { chooseAthleteFrames, quantizeLandmarks, type FrameLandmarks } from 'pipeline';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.join(HERE, '..');
const HARNESS_DIR = path.join(REPO_ROOT, 'mac-reference-harness');
const RESOURCES_DIR = path.join(HARNESS_DIR, 'Resources');
const BUNDLE_ID = 'com.shazamforskills.macreferenceharness.MacReferenceHarness';
const SCHEME = 'MacReferenceHarness';
const DELEGATE = 'cpu'; // see ADR 0015 decision #6 - GPU crashes in Simulator, not evaluated on device yet

export interface IOSExtractionResult {
  frames: FrameLandmarks[];
  width: number;
  height: number;
  fps: number;
}

export interface IOSExtractOptions {
  onDiagnostic?: (line: string) => void;
  /** How many people to detect per frame. Above 1, the athlete is selected
   * out of the detected bodies by movement (pipeline's `selectMovingTrack`)
   * instead of taking whichever person MediaPipe happened to return.
   *
   * Defaults to 2 rather than 1: harvested reference footage routinely has a
   * coach, a setter or a defender in shot, and the single-pose default fails
   * SILENTLY there - a clip of a hitter with a blocker at the net extracts at
   * 100% detection, with no discontinuity, as an extraction of the blocker.
   * Detecting a second body costs a little time per frame on an occasional,
   * human-supervised job and removes a whole class of invisible wrong data.
   * Pass 1 explicitly for footage you know holds exactly one person. */
  numPoses?: number;
}

/** The athlete's frames, chosen out of however many people were detected.
 * A single-pose extraction passes through untouched: `selectMovingTrack`
 * over one body per frame returns that body. */
export function selectAthleteFrames(
  parsed: { frames: FrameLandmarks[]; multiPoseFrames: Parameters<typeof chooseAthleteFrames>[0] },
  onDiagnostic?: (line: string) => void,
): FrameLandmarks[] {
  const result = chooseAthleteFrames(parsed.multiPoseFrames);
  // `parsed.frames` is already quantized (extractionOutputJson.ts); a chosen
  // track comes out of the RAW multi-pose frames, so it is quantized here to
  // land on the same numbers either way.
  if (!result.selected) return parsed.frames;
  const kept = result.frames.filter((f) => f.detected).length;
  onDiagnostic?.(
    `${(result.multiPoseFraction * 100).toFixed(0)}% of detected frames held more than one person; ` +
      `kept the one that moves (${kept}/${result.frames.length} frames, path ${result.track!.pathLength.toFixed(3)}, ` +
      `vertical ${result.track!.verticalRange.toFixed(3)})`,
  );
  // Low retention on a SINGLE-SHOT clip means the athlete's own track broke
  // apart, not that the clip is crowded - worth looking at before trusting
  // the result. On footage with hidden cuts it is expected, and means the
  // clip fails the "one continuous shot" rule anyway.
  if (result.retention < 0.8) {
    onDiagnostic?.(
      `  WARNING: only ${(result.retention * 100).toFixed(0)}% of detected frames survived selection. ` +
        `If this clip is one continuous shot, the track fragmented - check it with overlayFrames.ts.`,
    );
  }
  return quantizeLandmarks(result.frames);
}

function sh(cmd: string, args: string[], cwd?: string): string {
  return execFileSync(cmd, args, { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, env: { ...process.env, PATH: `/opt/homebrew/bin:${process.env.PATH}` } });
}

const SIM_NAME = 'shazam-mac-reference-harness';

/** Runtime identifiers look like `com.apple.CoreSimulator.SimRuntime.iOS-17-2`;
 * xcodebuild's `-destination OS=` wants `17.2`. */
export function osVersionFromRuntimeId(runtimeId: string): string {
  const m = /iOS-(\d+)-(\d+)/.exec(runtimeId);
  if (!m) throw new Error(`iosExtraction: could not read an iOS version out of runtime id "${runtimeId}"`);
  return `${m[1]}.${m[2]}`;
}

/**
 * A stable, dedicated Simulator so repeated ingestion runs don't each pay
 * for creating a new device. Created once, reused.
 *
 * Returns the runtime's OS version alongside the udid because `buildHarness`
 * needs it - see that function's comment for why the build destination has to
 * name the OS explicitly.
 *
 * The OS version comes from the runtime's own `version` field (`simctl list
 * runtimes`), NOT from `osVersionFromRuntimeId`'s identifier parse - the two
 * can disagree. Measured on this machine: the runtime identifier is
 * `...iOS-18-3` (no patch component - identifiers never carry one), but its
 * `version` field is `18.3.1`, and the actual Simulator device is reported by
 * `simctl list devices` as running `18.3.1`. `xcodebuild -destination`
 * matches on the device's ACTUAL OS, so `OS=18.3` finds nothing ("no
 * available devices matched the request") even though a `name=` match alone
 * would have found the right device - it refuses instead of guessing. This
 * is the same fragility the identifier-vs-marketing-version gap already
 * created for `osVersionFromRuntimeId` (kept, tested, and still used as a
 * fallback below for the corner case where a runtime looked up by identifier
 * is somehow missing from `list runtimes`) - a point release is exactly the
 * kind of drift a hardcoded parse of the identifier can never see coming.
 */
function ensureSimulator(): { udid: string; osVersion: string } {
  const runtimes = JSON.parse(sh('xcrun', ['simctl', 'list', 'runtimes', '--json'])).runtimes as
    { identifier: string; version: string }[];
  const versionFor = (runtimeId: string): string =>
    runtimes.find((r) => r.identifier === runtimeId)?.version ?? osVersionFromRuntimeId(runtimeId);

  const list = JSON.parse(sh('xcrun', ['simctl', 'list', 'devices', 'available', '--json']));
  for (const [runtimeId, devices] of Object.entries(list.devices) as [string, any[]][]) {
    const existing = devices.find((d: any) => d.name === SIM_NAME);
    if (existing) return { udid: existing.udid, osVersion: versionFor(runtimeId) };
  }
  const iosRuntime = runtimes.find((r) => r.identifier.includes('iOS'));
  if (!iosRuntime) throw new Error('iosExtraction: no iOS Simulator runtime installed - run `xcodebuild -downloadPlatform iOS`');
  const udid = sh('xcrun', ['simctl', 'create', SIM_NAME, 'com.apple.CoreSimulator.SimDeviceType.iPhone-15', iosRuntime.identifier]).trim();
  return { udid, osVersion: versionFor(iosRuntime.identifier) };
}

function bootIfNeeded(udid: string): void {
  const state = JSON.parse(sh('xcrun', ['simctl', 'list', 'devices', '--json'])).devices;
  const isBooted = Object.values(state).some((devices: any) => devices.some((d: any) => d.udid === udid && d.state === 'Booted'));
  if (!isBooted) sh('xcrun', ['simctl', 'boot', udid]);
}

/** Rebuilds the harness app fresh every call - see this file's own top
 * comment for why that per-call cost is acceptable here. Returns the built
 * .app path.
 *
 * The destination NAMES THE OS EXPLICITLY (`OS=17.2,name=...`). Both
 * obvious alternatives are broken when Xcode's bundled SDK is newer than
 * any installed Simulator runtime - measured on Xcode 16.2 (iOS 18.2 SDK)
 * with only an iOS 17.2 runtime present:
 *   - `id=<udid>`  -> "Unable to find a destination matching ... { platform:
 *     iOS Simulator, id:<udid> }", for a simulator that demonstrably exists,
 *     boots, and runs the built app.
 *   - `generic/platform=iOS Simulator` -> same refusal. It appeared to work
 *     twice before failing, so do not trust an incidental success here.
 * `xcodebuild -showdestinations` reports NO eligible destinations at all on
 * this configuration, yet an explicitly named OS+name destination builds
 * fine - Xcode's destination ENUMERATION only covers the newest SDK's
 * platform, while explicit resolution still works. Hence pinning.
 *
 * The clean fix is `xcodebuild -downloadPlatform iOS` to install the
 * matching runtime; this keeps the tool working without a multi-GB
 * download on a machine that already has a usable older runtime. */
function buildHarness(osVersion: string, onDiagnostic?: (line: string) => void): string {
  onDiagnostic?.('xcodegen generate...');
  sh('xcodegen', ['generate'], HARNESS_DIR);
  onDiagnostic?.('pod install...');
  sh('pod', ['install'], HARNESS_DIR);
  onDiagnostic?.('xcodebuild (this takes a while)...');
  sh(
    'xcodebuild',
    ['-workspace', 'MacReferenceHarness.xcworkspace', '-scheme', SCHEME, '-sdk', 'iphonesimulator', '-destination', `platform=iOS Simulator,OS=${osVersion},name=${SIM_NAME}`, 'build'],
    HARNESS_DIR,
  );
  const derivedDataBase = path.join(os.homedir(), 'Library/Developer/Xcode/DerivedData');
  const match = fs.readdirSync(derivedDataBase).find((d) => d.startsWith(`${SCHEME}-`));
  if (!match) throw new Error(`iosExtraction: couldn't find DerivedData build output for ${SCHEME}`);
  return path.join(derivedDataBase, match, 'Build/Products/Debug-iphonesimulator/MacReferenceHarness.app');
}

function appContainerDocuments(udid: string): string {
  const container = sh('xcrun', ['simctl', 'get_app_container', udid, BUNDLE_ID, 'data']).trim();
  return path.join(container, 'Documents');
}

/** Extracts one clip's landmarks via the on-device iOS SDK, through the
 * Simulator. See `extractClipsLandmarksIOS`. */
export async function extractClipLandmarksIOS(mp4Path: string, options: IOSExtractOptions = {}): Promise<IOSExtractionResult> {
  const [result] = await extractClipsLandmarksIOS([mp4Path], options);
  return result!;
}

/** Extracts several clips in ONE harness build and launch - the build is the
 * slow part (tens of seconds), and the harness already processes every clip
 * in its bundle. Stages ONLY these clips into the harness's Resources/
 * (clearing any other video left there from a previous call) so each run's
 * output is unambiguous. Results come back in input order. */
export async function extractClipsLandmarksIOS(mp4Paths: string[], options: IOSExtractOptions = {}): Promise<IOSExtractionResult[]> {
  const release = await acquireHarnessLock(options.onDiagnostic);
  try {
    return await extractWhileLocked(mp4Paths, options);
  } finally {
    release();
  }
}

const LOCK_PATH = path.join(HARNESS_DIR, '.extraction.lock');

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    // EPERM means the process exists but belongs to someone else.
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** A lock older than this is reclaimed even if its pid is alive: pids get
 * recycled, and a dead owner whose pid now belongs to an unrelated process
 * would otherwise block every later run forever. Far above any real batch
 * (84 clips took ~25 minutes on 2026-09-15). */
const LOCK_STALE_MS = 6 * 60 * 60 * 1000;

/** One harness run at a time, across processes. Every run wipes Resources/
 * and rebuilds the app, so two concurrent runs (two sessions ingesting at
 * once) silently swap each other's clips out and one waits forever for
 * output that will never be written - measured 2026-09-15. The lock holds the
 * owner's pid and start time, so a crashed owner's lock is reclaimed rather
 * than blocking every later run. */
async function acquireHarnessLock(onDiagnostic?: (line: string) => void): Promise<() => void> {
  let announced = false;
  for (;;) {
    try {
      fs.writeFileSync(LOCK_PATH, `${process.pid} ${Date.now()}`, { flag: 'wx' });
      return () => fs.rmSync(LOCK_PATH, { force: true });
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
    }
    const [ownerText, startedText] = fs.readFileSync(LOCK_PATH, 'utf8').trim().split(/\s+/);
    const owner = Number(ownerText);
    const ageMs = startedText === undefined ? 0 : Date.now() - Number(startedText);
    if (!Number.isInteger(owner) || !isProcessAlive(owner) || ageMs > LOCK_STALE_MS) {
      onDiagnostic?.(`reclaiming a stale harness lock (pid ${ownerText}, ${Math.round(ageMs / 60000)} min old)`);
      fs.rmSync(LOCK_PATH, { force: true });
      continue;
    }
    if (!announced) onDiagnostic?.(`harness busy (pid ${owner} holds ${LOCK_PATH}) - waiting`);
    announced = true;
    await new Promise((resolve) => setTimeout(resolve, 2000));
  }
}

async function extractWhileLocked(mp4Paths: string[], options: IOSExtractOptions): Promise<IOSExtractionResult[]> {
  const labels = mp4Paths.map((p) => path.basename(p, path.extname(p)));
  const duplicate = labels.find((label, i) => labels.indexOf(label) !== i);
  if (duplicate) throw new Error(`iosExtraction: two clips share the label "${duplicate}" - the harness names its output by file basename`);
  options.onDiagnostic?.(`staging ${labels.join(', ')} into mac-reference-harness/Resources/`);

  fs.mkdirSync(RESOURCES_DIR, { recursive: true });
  for (const f of fs.readdirSync(RESOURCES_DIR)) {
    if (/\.(mp4|mov)$/i.test(f)) fs.rmSync(path.join(RESOURCES_DIR, f));
  }
  mp4Paths.forEach((p, i) => fs.copyFileSync(p, path.join(RESOURCES_DIR, `${labels[i]}${path.extname(p)}`)));

  const modelSrc = path.join(REPO_ROOT, 'scripts', 'models', 'pose_landmarker_full.task');
  const modelDst = path.join(RESOURCES_DIR, 'pose_landmarker_full.task');
  if (!fs.existsSync(modelDst)) {
    if (!fs.existsSync(modelSrc)) throw new Error(`iosExtraction: no model at ${modelSrc} - run \`npm run fetch-model --workspace scripts\``);
    fs.copyFileSync(modelSrc, modelDst);
  }

  const { udid, osVersion } = ensureSimulator();
  bootIfNeeded(udid);
  const appPath = buildHarness(osVersion, options.onDiagnostic);

  try {
    execFileSync('xcrun', ['simctl', 'terminate', udid, BUNDLE_ID], { stdio: 'ignore' });
  } catch {
    // not running - fine
  }
  // install MUST happen before get_app_container - on a brand-new
  // Simulator (or after this app was never installed there before),
  // get_app_container fails with a bare "No such file or directory" since
  // there is no container yet, which reads like a Simulator-state bug
  // rather than "wrong order of two calls" - confirmed by hitting this for
  // real on the first live run against a fresh `shazam-mac-reference-harness`
  // device.
  sh('xcrun', ['simctl', 'install', udid, appPath]);
  const docsDir = appContainerDocuments(udid);
  const outPaths = labels.map((label) => path.join(docsDir, `${label}.${DELEGATE}.landmarks.json`));
  for (const outPath of outPaths) fs.rmSync(outPath, { force: true });

  // `-numPoses N` reaches the harness as a UserDefaults key - the standard
  // way to pass an argument to an app the Simulator launches for you.
  sh('xcrun', ['simctl', 'launch', udid, BUNDLE_ID, '-numPoses', String(options.numPoses ?? 2)]);

  options.onDiagnostic?.('waiting for extraction to finish...');
  // Scales with the batch: the harness works through clips one at a time.
  const timeoutMs = 5 * 60 * 1000 * mp4Paths.length;
  const start = Date.now();
  while (!outPaths.every((outPath) => fs.existsSync(outPath))) {
    if (Date.now() - start > timeoutMs) {
      const missing = outPaths.filter((outPath) => !fs.existsSync(outPath));
      throw new Error(`iosExtraction: timed out waiting for ${missing.join(', ')} - check the Simulator directly (\`xcrun simctl io ${udid} screenshot ...\`)`);
    }
    await new Promise((resolve) => setTimeout(resolve, 2000));
  }
  // The app writes atomically (one `Data.write(to:)` call) but give the
  // filesystem a beat to settle before reading, same caution
  // ondeviceParityTest.ts's own polling loops used successfully this session.
  await new Promise((resolve) => setTimeout(resolve, 500));

  return outPaths.map((outPath) => {
    const parsed = parseExtractionOutputJson(fs.readFileSync(outPath, 'utf8'));
    const frames = selectAthleteFrames(parsed, options.onDiagnostic);
    return { frames, width: parsed.width, height: parsed.height, fps: parsed.fps };
  });
}

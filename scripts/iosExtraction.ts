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
import type { FrameLandmarks } from 'pipeline';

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
}

function sh(cmd: string, args: string[], cwd?: string): string {
  return execFileSync(cmd, args, { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, env: { ...process.env, PATH: `/opt/homebrew/bin:${process.env.PATH}` } });
}

/** A stable, dedicated Simulator so repeated ingestion runs don't each pay
 * for creating a new device. Created once, reused. */
function ensureSimulator(): string {
  const list = JSON.parse(sh('xcrun', ['simctl', 'list', 'devices', 'available', '--json']));
  for (const runtime of Object.values(list.devices) as any[]) {
    const existing = runtime.find((d: any) => d.name === 'shazam-mac-reference-harness');
    if (existing) return existing.udid;
  }
  const runtimes = JSON.parse(sh('xcrun', ['simctl', 'list', 'runtimes', '--json']));
  const iosRuntime = runtimes.runtimes.find((r: any) => r.identifier.includes('iOS'));
  if (!iosRuntime) throw new Error('iosExtraction: no iOS Simulator runtime installed - run `xcodebuild -downloadPlatform iOS`');
  const udid = sh('xcrun', ['simctl', 'create', 'shazam-mac-reference-harness', 'com.apple.CoreSimulator.SimDeviceType.iPhone-15', iosRuntime.identifier]).trim();
  return udid;
}

function bootIfNeeded(udid: string): void {
  const state = JSON.parse(sh('xcrun', ['simctl', 'list', 'devices', '--json'])).devices;
  const isBooted = Object.values(state).some((devices: any) => devices.some((d: any) => d.udid === udid && d.state === 'Booted'));
  if (!isBooted) sh('xcrun', ['simctl', 'boot', udid]);
}

/** Rebuilds the harness app fresh every call - see this file's own top
 * comment for why that per-call cost is acceptable here. Returns the built
 * .app path. */
function buildHarness(udid: string, onDiagnostic?: (line: string) => void): string {
  onDiagnostic?.('xcodegen generate...');
  sh('xcodegen', ['generate'], HARNESS_DIR);
  onDiagnostic?.('pod install...');
  sh('pod', ['install'], HARNESS_DIR);
  onDiagnostic?.('xcodebuild (this takes a while)...');
  sh(
    'xcodebuild',
    ['-workspace', 'MacReferenceHarness.xcworkspace', '-scheme', SCHEME, '-sdk', 'iphonesimulator', '-destination', `platform=iOS Simulator,id=${udid}`, 'build'],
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
 * Simulator. Stages ONLY this clip into the harness's Resources/ (clearing
 * any other video left there from a previous call) so each run's output is
 * unambiguous - the harness itself always processes every clip it finds. */
export async function extractClipLandmarksIOS(mp4Path: string, options: IOSExtractOptions = {}): Promise<IOSExtractionResult> {
  const label = path.basename(mp4Path, path.extname(mp4Path));
  options.onDiagnostic?.(`staging ${label} into mac-reference-harness/Resources/`);

  fs.mkdirSync(RESOURCES_DIR, { recursive: true });
  for (const f of fs.readdirSync(RESOURCES_DIR)) {
    if (/\.(mp4|mov)$/i.test(f)) fs.rmSync(path.join(RESOURCES_DIR, f));
  }
  fs.copyFileSync(mp4Path, path.join(RESOURCES_DIR, `${label}${path.extname(mp4Path)}`));

  const modelSrc = path.join(REPO_ROOT, 'scripts', 'models', 'pose_landmarker_full.task');
  const modelDst = path.join(RESOURCES_DIR, 'pose_landmarker_full.task');
  if (!fs.existsSync(modelDst)) {
    if (!fs.existsSync(modelSrc)) throw new Error(`iosExtraction: no model at ${modelSrc} - run \`npm run fetch-model --workspace scripts\``);
    fs.copyFileSync(modelSrc, modelDst);
  }

  const udid = ensureSimulator();
  bootIfNeeded(udid);
  const appPath = buildHarness(udid, options.onDiagnostic);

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
  const outPath = path.join(docsDir, `${label}.${DELEGATE}.landmarks.json`);
  fs.rmSync(outPath, { force: true });

  sh('xcrun', ['simctl', 'launch', udid, BUNDLE_ID]);

  options.onDiagnostic?.('waiting for extraction to finish...');
  const timeoutMs = 5 * 60 * 1000;
  const start = Date.now();
  while (!fs.existsSync(outPath)) {
    if (Date.now() - start > timeoutMs) {
      throw new Error(`iosExtraction: timed out waiting for ${outPath} - check the Simulator directly (\`xcrun simctl io ${udid} screenshot ...\`)`);
    }
    await new Promise((resolve) => setTimeout(resolve, 2000));
  }
  // The app writes atomically (one `Data.write(to:)` call) but give the
  // filesystem a beat to settle before reading, same caution
  // ondeviceParityTest.ts's own polling loops used successfully this session.
  await new Promise((resolve) => setTimeout(resolve, 500));

  const raw = JSON.parse(fs.readFileSync(outPath, 'utf8')) as {
    width: number;
    height: number;
    fps: number;
    results: Array<{ frameIdx: number; timestampMs: number; detected?: boolean; image?: number[][]; world?: number[][] }>;
  };
  const frames: FrameLandmarks[] = raw.results.map((r) => ({
    frameIdx: r.frameIdx,
    timestampMs: r.timestampMs,
    detected: !!r.detected,
    image: r.image as FrameLandmarks['image'],
    world: r.world as FrameLandmarks['world'],
  }));
  return { frames, width: raw.width, height: raw.height, fps: raw.fps };
}

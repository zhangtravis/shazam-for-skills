// DEPRECATED for production as of docs/decisions/0015-on-device-ios-extraction.md
// - kept for Travis / comparison experiments (e.g. scripts/analyzeAttempt.ts,
// scripts/ingestReferences.ts), not the production path. Both extraction jobs
// now run on-device via the official MediaPipe iOS SDK
// (app/modules/pose-extractor/, mac-reference-harness/) instead.
//
// The ONE pose-extraction entrypoint: video path in, FrameLandmarks[] out.
//
// Wraps extractor/extract_poses.py (MediaPipe's native Python binding, ADR
// 0002) and replaces scripts/browserExtraction.ts's headless-Chromium/WASM
// harness for every caller - reference clips AND user attempts, one code
// path, no branching on job type (issue #38).
//
// Why one runtime is a correctness requirement, not deduplication: a
// tolerance band is a measurement comparison. `diffMetric` asks whether a
// user's value falls inside a range built from reference clips, which is
// only meaningful if both numbers came from the same instrument. Extract
// references natively and attempts under WASM and any systematic difference
// between the two implementations lands in the user's diff AS IF it were a
// form error - a constant offset on every user, invisible in testing
// because both paths "work", indistinguishable from real coaching signal.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import type { FrameLandmarks } from 'pipeline';

const execFileAsync = promisify(execFile);

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.join(HERE, '..');

export const EXTRACTOR_PYTHON = path.join(REPO_ROOT, 'extractor', '.venv', 'bin', 'python');
export const EXTRACT_SCRIPT = path.join(REPO_ROOT, 'extractor', 'extract_poses.py');

export const MISSING_VENV_MESSAGE =
  `Python extractor venv missing at ${EXTRACTOR_PYTHON}.\n` +
  `  cd extractor && uv venv --python 3.12 && uv pip install -e ".[dev]"\n` +
  `  npm run fetch-model --workspace scripts`;

export interface ExtractionResult {
  frames: FrameLandmarks[];
  width: number;
  height: number;
  /** The rate timestamps were computed against - the `fps` option when one
   * was passed, otherwise the container's declared rate. */
  fps: number;
  /** Frames actually DECODED, not the container's `nb_frames` estimate.
   * extract_poses.py deliberately returns the former; the latter is derived
   * from container metadata and is wrong on some encoders. */
  frameCount: number;
}

export interface ExtractOptions {
  /**
   * Frame rate to compute timestamps against. Pass `probeVideo`'s `fps`
   * (ffprobe) rather than letting the extractor fall back to OpenCV's
   * `CAP_PROP_FPS`.
   *
   * probeVideo.ts calls ffprobe the ground truth for frame rate and every
   * caller already probed the clip for other reasons, so passing it keeps
   * the timestamp basis identical to what the browser harness used. That
   * matters while #12's extractor comparison is still open: it leaves the
   * pose ENGINE as the only thing that changed between the two paths, so a
   * measured difference is attributable to one variable rather than two.
   */
  fps?: number;
  /** Receives extract_poses.py's stderr diagnostics (it prints a
   * "N/M frames detected (WxH @ F fps)" summary there, JSON goes to the
   * --out file). Lets a CLI print it and a worker log it without this
   * module deciding which. */
  onDiagnostic?: (line: string) => void;
}

/** Thrown when the venv is missing, so callers can distinguish "this
 * machine isn't set up" from "this clip failed to extract". */
export class ExtractorNotInstalledError extends Error {
  constructor() {
    super(MISSING_VENV_MESSAGE);
    this.name = 'ExtractorNotInstalledError';
  }
}

export function isExtractorInstalled(): boolean {
  return fs.existsSync(EXTRACTOR_PYTHON);
}

/**
 * Extracts pose landmarks from one video file.
 *
 * Sequential decode, one pass, no seeking - which is the substantive
 * difference from the browser harness this replaces. A `<video>` element
 * gives JS no way to read frames other than seeking `currentTime` per
 * frame, and on variable-frame-rate footage (every iPhone clip) a seek can
 * land on a different frame than intended. Two extractors that sample
 * different INSTANTS of the same clip disagree no matter how precise either
 * one is; that, not float precision, is the largest expected divergence
 * between the two paths. See extractor/README.md § Known gap.
 */
export async function extractClipLandmarks(
  videoPath: string,
  options: ExtractOptions = {},
): Promise<ExtractionResult> {
  if (!isExtractorInstalled()) throw new ExtractorNotInstalledError();
  if (!fs.existsSync(videoPath)) throw new Error(`extractClipLandmarks: no such video: ${videoPath}`);

  // JSON goes to a file, never stdout. extractor/README.md is explicit:
  // execFile truncates stdout at a 1MB buffer AND REPORTS SUCCESS, and a 4K
  // attempt clip serializes to several MB - so reading landmarks off stdout
  // fails silently on exactly the clips that matter most. Unique name
  // because two workers may extract concurrently against one repo checkout.
  const outPath = path.join(
    os.tmpdir(),
    `shazam-landmarks-${process.pid}-${crypto.randomBytes(6).toString('hex')}.json`,
  );

  const args = [EXTRACT_SCRIPT, videoPath, '--out', outPath];
  if (options.fps) args.push('--fps', String(options.fps));

  try {
    const { stderr } = await execFileAsync(EXTRACTOR_PYTHON, args, {
      maxBuffer: 8 * 1024 * 1024, // only the --out path and diagnostics land here
    });
    const summary = (stderr ?? '')
      .trim()
      .split('\n')
      .filter((line) => /frames detected/.test(line))
      .pop();
    if (summary && options.onDiagnostic) options.onDiagnostic(summary);

    return readExtraction(outPath);
  } catch (err) {
    // execFile rejects with stderr attached on a non-zero exit. Surfacing
    // the tail of it matters: extract_poses.py prints a clean actionable
    // line for the common failures (missing model, unreadable video) rather
    // than a traceback, and swallowing it would turn those into "exit 1".
    const stderr = (err as { stderr?: string }).stderr;
    if (stderr) throw new Error(`extract_poses.py failed:\n${stderr.trim().slice(-1200)}`);
    throw err;
  } finally {
    // The JSON is a transport detail between two processes, not an
    // artifact. Landmarks are persisted to pose_extractions.landmarks by
    // the caller that wanted them; leaving multi-MB copies on disk just
    // accumulates untracked residue.
    fs.rmSync(outPath, { force: true });
  }
}

function readExtraction(outPath: string): ExtractionResult {
  const raw = JSON.parse(fs.readFileSync(outPath, 'utf8')) as {
    width: number;
    height: number;
    fps: number;
    frameCount: number;
    results: Array<{
      frameIdx: number;
      timestampMs: number;
      detected?: boolean;
      image?: number[][];
      world?: number[][];
    }>;
  };

  // `detected: !!r.detected` rather than passing it through: an undetected
  // frame carries NO landmark keys at all in this JSON shape (not nulls,
  // not empty lists), so `detected` is the only field guaranteed present.
  const frames: FrameLandmarks[] = raw.results.map((r) => ({
    frameIdx: r.frameIdx,
    timestampMs: r.timestampMs,
    detected: !!r.detected,
    image: r.image as FrameLandmarks['image'],
    world: r.world as FrameLandmarks['world'],
  }));

  return { frames, width: raw.width, height: raw.height, fps: raw.fps, frameCount: raw.frameCount };
}

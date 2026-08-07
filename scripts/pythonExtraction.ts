// Shared Python (extractor/) pose-extraction bootstrap - one sequential
// decode pass via MediaPipe's native binding, no browser, no per-frame
// seeking (see docs/decisions/0002-python-only-for-the-extractor.md and
// extractor/README.md). Factored out here - matching browserExtraction.ts's
// own reasoning - so a second caller (mocapWorker.ts) is a clean import
// instead of a copy of what ingestReferences.ts already had inline.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import type { FrameLandmarks } from 'pipeline';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.join(HERE, '..');
const EXTRACTOR = path.join(REPO_ROOT, 'extractor', '.venv', 'bin', 'python');
const EXTRACT_SCRIPT = path.join(REPO_ROOT, 'extractor', 'extract_poses.py');

export interface PythonExtractionResult {
  frames: FrameLandmarks[];
  width: number;
  height: number;
  fps: number;
}

/**
 * Runs `extractor/extract_poses.py` against one video file already on disk.
 * No ffprobe call needed first (unlike the browser path) - `extract_poses.py`
 * reads fps/frame count itself via OpenCV and returns them in its own JSON.
 *
 * `outPath` is a scratch file the caller owns cleanup of, not stdout - a
 * multi-MB attempt clip's landmark JSON can exceed `spawnSync`'s stdout
 * buffer even at the 64MB cap raised here, and per extractor/README.md,
 * `execFile`-family stdout truncation reports SUCCESS, not an error - a
 * silent corruption risk a file write doesn't have.
 */
export function extractLandmarksPython(videoPath: string, outPath: string): PythonExtractionResult {
  if (!fs.existsSync(EXTRACTOR)) {
    throw new Error(
      `Python extractor venv missing at ${EXTRACTOR}.\n` +
        `  cd extractor && uv venv --python 3.12 && uv pip install -e ".[dev]"`,
    );
  }
  fs.mkdirSync(path.dirname(outPath), { recursive: true });

  const proc = spawnSync(EXTRACTOR, [EXTRACT_SCRIPT, videoPath, '--out', outPath], {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  if (proc.status !== 0) {
    throw new Error(`extract_poses.py failed (exit ${proc.status}):\n${proc.stderr?.slice(-1200)}`);
  }
  // Diagnostics go to stderr by design; surface the detection count, the
  // single most useful signal about whether a clip is usable at all.
  const summary = (proc.stderr ?? '').trim().split('\n').filter((l) => /frames detected/.test(l)).pop();
  if (summary) console.log(`  ${summary}`);

  const raw = JSON.parse(fs.readFileSync(outPath, 'utf8'));
  const frames: FrameLandmarks[] = raw.results.map((r: any) => ({
    frameIdx: r.frameIdx,
    timestampMs: r.timestampMs,
    detected: !!r.detected,
    image: r.image,
    world: r.world,
  }));
  return { frames, width: raw.width, height: raw.height, fps: raw.fps };
}

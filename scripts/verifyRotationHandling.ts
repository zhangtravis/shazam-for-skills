/**
 * Verifies that the Swift extractor handles video rotation metadata, using the
 * REAL extraction path (iOS Simulator harness), not a synthetic stand-in.
 *
 * Why this exists as a script rather than a unit test: the logic under test is
 * Swift (`PoseExtractionHarness.displayOrientation` / `toDisplaySpace`), this
 * repo has no Swift test target, and the property that matters is only
 * observable end to end - MediaPipe's own behaviour is half of it. Running it
 * needs Xcode + a booted Simulator and takes a few minutes, so it is not part
 * of `npm test`. Run it after touching orientation handling:
 *
 *   cd scripts && npx tsx verifyRotationHandling.ts [sourceClip.mp4]
 *
 * The bug it pins: an iPhone portrait recording is stored as a LANDSCAPE pixel
 * buffer plus a display matrix. AVAssetReader hands back the raw buffer, so
 * MediaPipe saw the subject lying on their side - detection fell to 102/130
 * frames on a real clip and every skeleton overlay drew sideways, while the
 * phase stills (AVAssetImageGenerator, which applies the transform) were
 * upright. Two halves to the fix, and this checks both: pass the orientation
 * to MPImage so inference runs upright, THEN map the returned landmarks into
 * display space, because MediaPipe reports them against the original buffer.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { extractClipLandmarksIOS } from './iosExtraction.ts';

const DEFAULT_SOURCE = 'reference-archive/basketball-free-throw/flow-2026-08-02-right.mp4';
// Decode/rounding noise between two encodes of the same footage. Measured
// spread on the reference clip is ~0.017-0.027; anything near 0.5 is a
// rotation error, so this threshold separates the two by an order of magnitude.
const MAX_JOINT_DELTA = 0.05;

interface Frame {
  image?: number[][] | null;
  detected: boolean;
}

function ffmpeg(args: string[]): void {
  execFileSync('ffmpeg', ['-y', '-v', 'error', ...args], { stdio: 'inherit' });
}

/** Same shape a phone produces: pixels rotated one way, a display matrix
 * rotating them back. `transpose` and `display_rotation` must oppose each
 * other or the clip is genuinely sideways rather than merely stored that way. */
function makeRotatedClip(source: string, outPath: string, transpose: '1' | '2', rotation: '90' | '-90'): string {
  const intermediate = `${outPath}.pixels.mp4`;
  ffmpeg(['-i', source, '-vf', `transpose=${transpose}`, '-an', intermediate]);
  ffmpeg(['-display_rotation', rotation, '-i', intermediate, '-c', 'copy', outPath]);
  fs.rmSync(intermediate, { force: true });
  return outPath;
}

function summarise(label: string, frames: Frame[]): { detected: number; img: number[][] } {
  const detected = frames.filter((f) => f.detected);
  const mid = detected[Math.floor(detected.length / 2)];
  if (!mid?.image) throw new Error(`${label}: no detected frame to compare`);
  const xs = mid.image.map((l) => l[0]);
  const ys = mid.image.map((l) => l[1]);
  const w = Math.max(...xs) - Math.min(...xs);
  const h = Math.max(...ys) - Math.min(...ys);
  console.log(
    `  ${label.padEnd(16)} detected ${detected.length}/${frames.length}  ` +
      `bbox ${w.toFixed(3)}w x ${h.toFixed(3)}h  ${h > w ? 'UPRIGHT' : 'SIDEWAYS'}`,
  );
  if (h <= w) throw new Error(`${label}: subject came back sideways (bbox is wider than tall)`);
  return { detected: detected.length, img: mid.image };
}

const source = process.argv[2] ?? DEFAULT_SOURCE;
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rotation-check-'));

try {
  console.log(`source: ${source}`);
  const baseline = summarise('upright (truth)', (await extractClipLandmarksIOS(source, { fps: 30 })).frames as Frame[]);

  const cases: Array<[string, '1' | '2', '90' | '-90']> = [
    ['stored cw', '2', '90'],
    ['stored ccw', '1', '-90'],
  ];

  let failures = 0;
  for (const [label, transpose, rotation] of cases) {
    const clip = makeRotatedClip(source, path.join(tmpDir, `${label.replace(/\s/g, '_')}.mp4`), transpose, rotation);
    const result = summarise(label, (await extractClipLandmarksIOS(clip, { fps: 30 })).frames as Frame[]);
    const delta = Math.max(
      ...baseline.img.map((l, i) => Math.hypot(l[0] - result.img[i][0], l[1] - result.img[i][1])),
    );
    const ok = delta < MAX_JOINT_DELTA;
    console.log(`  ${label.padEnd(16)} max joint delta vs truth: ${delta.toFixed(4)}  ${ok ? 'PASS' : 'FAIL'}`);
    if (!ok) failures += 1;
  }

  if (failures > 0) {
    console.error(`\n${failures} rotation case(s) FAILED - landmarks do not agree with the upright encode.`);
    process.exit(1);
  }
  console.log('\nAll rotation cases pass.');
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}

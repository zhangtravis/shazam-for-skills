/**
 * Verifies that the Swift extractor handles video rotation metadata, using the
 * REAL extraction path (iOS Simulator harness), not a synthetic stand-in.
 *
 * Why this exists as a script rather than a unit test: the logic under test is
 * Swift (`PoseExtractionHarness.displayOrientation` / `FrameRotator`), this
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
 * upright. `FrameRotator` fixes it by rotating frames before MediaPipe sees
 * them; that Swift doc comment records why the obvious `MPImage(orientation:)`
 * route is wrong.
 *
 * SYNTHETIC CLIPS ARE WEAKER EVIDENCE THAN A REAL ONE. The ffmpeg-built cases
 * below once passed against a fix that was badly broken on real phone footage,
 * which is how that fix shipped. Prefer passing a clip pulled off the device:
 *
 *   xcrun devicectl device copy from --device <udid> \
 *     --domain-type appDataContainer --domain-identifier com.shazamforskills.app \
 *     --source Documents/attempts/<file>.mov --destination ./clip.mov
 *   npx tsx verifyRotationHandling.ts ./clip.mov
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { extractClipLandmarksIOS } from './iosExtraction';

const DEFAULT_SOURCE = 'reference-archive/basketball-free-throw/flow-2026-08-02-right.mp4';
// Decode/rounding noise between two encodes of the same footage. Measured
// spread on the reference clip is ~0.017-0.027; anything near 0.5 is a
// rotation error, so this threshold separates the two by an order of magnitude.
const MAX_JOINT_DELTA = 0.05;

interface Frame {
  image?: number[][] | null;
  detected: boolean;
  frameIdx: number;
}

/**
 * Median, over every frame BOTH runs detected, of that frame's largest
 * per-joint distance.
 *
 * Two details this gets right that the first version did not. It pairs frames
 * by `frameIdx`, not by position among detected frames - when two encodes
 * detect different counts (115 vs 109 on a real clip), position-matching
 * silently compares different physical moments. And it takes the median rather
 * than the worst frame, because a fast-moving limb at visibility 0.05 can
 * legitimately differ between two encodes of the same footage, while a
 * rotation error is wrong on EVERY frame - the median separates those, a max
 * does not.
 */
function medianFrameDelta(baseline: Frame[], candidate: Frame[]): number {
  const byIdx = new Map(candidate.filter((f) => f.detected && f.image).map((f) => [f.frameIdx, f.image!]));
  const perFrame: number[] = [];
  for (const frame of baseline) {
    if (!frame.detected || !frame.image) continue;
    const other = byIdx.get(frame.frameIdx);
    if (!other) continue;
    perFrame.push(Math.max(...frame.image.map((l, i) => Math.hypot(l[0] - other[i][0], l[1] - other[i][1]))));
  }
  if (perFrame.length === 0) throw new Error('no commonly-detected frames to compare');
  perFrame.sort((a, b) => a - b);
  return perFrame[Math.floor(perFrame.length / 2)];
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

const NOSE = 0;
const SHOULDER = 11;
const HIP = 23;
const ANKLE = 27;

/**
 * A bounding box alone is NOT enough, and assuming it was is how a broken fix
 * once passed this script: `MPImage(orientation:)` returned poses that were
 * upright-shaped but collapsed - every joint stacked within 0.06 of the next -
 * and a w/h check waves that through. Anatomy does not: on a standing subject
 * the nose is above the shoulder is above the hip is above the ankle, and no
 * amount of squashing or rotation preserves that ordering by accident.
 */
function assertAnatomy(label: string, img: number[][]): void {
  const y = (i: number) => img[i][1];
  const ordered = y(NOSE) < y(SHOULDER) && y(SHOULDER) < y(HIP) && y(HIP) < y(ANKLE);
  if (!ordered) {
    throw new Error(
      `${label}: joints are not in head-to-foot order - nose ${y(NOSE).toFixed(3)}, ` +
        `shoulder ${y(SHOULDER).toFixed(3)}, hip ${y(HIP).toFixed(3)}, ankle ${y(ANKLE).toFixed(3)}`,
    );
  }
  const height = y(ANKLE) - y(NOSE);
  if (height < 0.25) {
    throw new Error(`${label}: subject spans only ${height.toFixed(3)} of frame height - pose is collapsed`);
  }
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
  assertAnatomy(label, mid.image);
  return { detected: detected.length, img: mid.image };
}

async function main(): Promise<void> {
  const source = process.argv[2] ?? DEFAULT_SOURCE;
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rotation-check-'));

  try {
    console.log(`source: ${source}`);
    const baselineFrames = (await extractClipLandmarksIOS(source)).frames as Frame[];
    const baseline = summarise('upright (truth)', baselineFrames);

    // The transpose and the display matrix must CANCEL, or the fixture itself is
    // 180 degrees out and the clip genuinely displays upside down - which an
    // earlier version of this script got wrong in both cases, and then passed a
    // broken fix. Verify a new pairing by eye before trusting it:
    //   ffmpeg -i fixture.mp4 -frames:v 1 -update 1 frame.png
    const cases: Array<[string, '1' | '2', '90' | '-90']> = [
      ['stored cw', '1', '90'],
      ['stored ccw', '2', '-90'],
    ];

    let failures = 0;
    for (const [label, transpose, rotation] of cases) {
      const clip = makeRotatedClip(source, path.join(tmpDir, `${label.replace(/\s/g, '_')}.mp4`), transpose, rotation);
      const candidateFrames = (await extractClipLandmarksIOS(clip)).frames as Frame[];
      const result = summarise(label, candidateFrames);
      const delta = medianFrameDelta(baselineFrames, candidateFrames);
      // Detection rate is its own signal: the broken MPImage(orientation:) fix
      // shrank the subject inside a wrongly-sized canvas, and the first symptom
      // was frames dropping out (102 -> 77 on a real clip) before anything about
      // the coordinates looked wrong.
      const rateOk = result.detected >= baseline.detected * 0.8;
      const ok = delta < MAX_JOINT_DELTA && rateOk;
      console.log(
        `  ${label.padEnd(16)} median frame delta vs truth: ${delta.toFixed(4)}  ` +
          `detection ${result.detected}/${baseline.detected} of baseline  ${ok ? 'PASS' : 'FAIL'}`,
      );
      if (!ok) failures += 1;
    }

    if (failures > 0) {
      console.error(`\n${failures} rotation case(s) FAILED - landmarks do not agree with the upright encode.`);
      process.exitCode = 1;
      return;
    }
    console.log('\nAll rotation cases pass.');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});

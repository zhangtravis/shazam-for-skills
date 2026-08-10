// Concretely validates that the pipeline's outputs are sufficient to
// annotate a rendered frame: given a clip + a phase's frame landmarks +
// the coach's `priorityJoint` pick, draw the skeleton and a flaw-callout
// circle at that joint's own already-known coordinates - no re-detection,
// no guessing, pure coordinate math (see docs/PIPELINE.md §11).
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { createCanvas, loadImage } from 'canvas';
import {
  LEFT_ELBOW, RIGHT_ELBOW, LEFT_KNEE, RIGHT_KNEE, LEFT_WRIST, RIGHT_WRIST,
  LEFT_ANKLE, RIGHT_ANKLE, LEFT_SHOULDER, RIGHT_SHOULDER, LEFT_HIP, RIGHT_HIP,
  type Side,
} from 'pipeline';
import type { Joint } from 'coach';

const execFileAsync = promisify(execFile);

const POSE_CONNECTIONS: Array<[number, number]> = [
  [0, 1], [1, 2], [2, 3], [3, 7], [0, 4], [4, 5], [5, 6], [6, 8], [9, 10],
  [11, 12], [11, 13], [13, 15], [15, 17], [15, 19], [15, 21], [17, 19],
  [12, 14], [14, 16], [16, 18], [16, 20], [16, 22], [18, 20],
  [11, 23], [12, 24], [23, 24],
  [23, 25], [25, 27], [27, 29], [29, 31], [27, 31],
  [24, 26], [26, 28], [28, 30], [30, 32], [28, 32],
];

const TELESTRATOR = '#FFD447';
const CHALK = '#F2F4F6';
const FLAG = '#FF6B4A';

// Mirrors devtools/review/public/app.js's drawSkeleton exactly (same
// constant, same reasoning) - MediaPipe `visibility` scores "unoccluded in
// the image", not "did the model track this joint". On a side-view clip the
// far arm sits below this bar for the whole clip (measured: left elbow
// averages 0.16 on free-throw-right, never once clears 0.5) while the model
// still emits stable, anatomically plausible coordinates for it. This used
// to make renderAnnotatedFrame DROP those landmarks entirely - the exact
// "whole far arm vanishes" bug the devtool's own drawSkeleton was fixed for
// (see SESSION-NOTES 2026-08-03/04) - except that fix only ever landed in
// the devtool's client-side JS, never here, so every REAL user-facing still
// (an attempt's or a reference clip's, via renderKeyFrameStills) has been
// shipping with the bug the whole time. Low-confidence joints now draw
// dashed + dimmed instead of not at all - shows what the model actually
// produced rather than pretending it saw nothing.
const CONFIDENT_VISIBILITY = 0.5;
const TELESTRATOR_DIM = 'rgba(255, 212, 71, 0.5)';
const CHALK_DIM = 'rgba(242, 244, 246, 0.5)';

// Full six-joint set `coach`'s Joint type declares, not just the four
// basketball's own metrics touch - a future skill's priority joint (e.g.
// hip rotation in a golf swing) must already be drawable here.
const JOINT_TO_LANDMARKS: Record<Joint, [number, number]> = {
  elbow: [LEFT_ELBOW, RIGHT_ELBOW],
  knee: [LEFT_KNEE, RIGHT_KNEE],
  wrist: [LEFT_WRIST, RIGHT_WRIST],
  ankle: [LEFT_ANKLE, RIGHT_ANKLE],
  shoulder: [LEFT_SHOULDER, RIGHT_SHOULDER],
  hip: [LEFT_HIP, RIGHT_HIP],
};

async function extractStillFrame(videoPath: string, timestampSeconds: number, outPath: string): Promise<void> {
  await execFileAsync('ffmpeg', ['-y', '-ss', String(timestampSeconds), '-i', videoPath, '-frames:v', '1', outPath]);
}

/** Where the raw (un-annotated) still comes from before drawing on it.
 * `fromVideo` ffmpeg-grabs a frame from a full video (reference-clip
 * ingestion, and the deprecated Python attempt path, both of which still
 * have the whole video locally). `preExtracted` points at a still the app
 * already grabbed on-device (ADR 0015's attempt path) - no video, no
 * ffmpeg, since the exact right frame already exists as a file. */
export type StillSource =
  | { kind: 'fromVideo'; videoPath: string; timestampSeconds: number }
  | { kind: 'preExtracted'; stillPath: string };

export interface RenderAnnotatedFrameInput {
  source: StillSource;
  imageLandmarks: Array<[number, number, number, number]>;
  side: Side;
  priorityJoint: Joint | null;
  outPath: string;
}

export async function renderAnnotatedFrame({
  source,
  imageLandmarks,
  side,
  priorityJoint,
  outPath,
}: RenderAnnotatedFrameInput): Promise<string> {
  // Random, not derived from outPath alone: renderKeyFrameStills.ts runs
  // every phase concurrently, and a retried/re-queued job can call this
  // again for the same extraction+phase while an earlier attempt's own
  // still-in-flight ffmpeg/unlink is finishing - two invocations racing on
  // the identical intermediate filename produced a real, intermittent
  // ENOENT (one invocation's cleanup unlinking the file the other was still
  // using). Random makes a collision structurally impossible rather than
  // just unlikely. Only relevant for `fromVideo` - a `preExtracted` still is
  // read-only input here, not a temp file this function created or owns.
  const stillPath = source.kind === 'fromVideo' ? `${outPath}.${crypto.randomUUID()}.still.png` : source.stillPath;
  if (source.kind === 'fromVideo') {
    await extractStillFrame(source.videoPath, source.timestampSeconds, stillPath);
  }

  const image = await loadImage(stillPath);
  const canvas = createCanvas(image.width, image.height);
  const ctx = canvas.getContext('2d');
  ctx.drawImage(image, 0, 0);

  const points = imageLandmarks.map(([x, y]) => [x * image.width, y * image.height]);
  const confident = imageLandmarks.map(([, , , v]) => v >= CONFIDENT_VISIBILITY);

  // Low-confidence pass first so the confident skeleton draws over it
  // wherever the two overlap, rather than being dimmed by it - same order
  // as the devtool's drawSkeleton.
  for (const confidentPass of [false, true]) {
    ctx.setLineDash(confidentPass ? [] : [4, 3]);
    ctx.strokeStyle = confidentPass ? TELESTRATOR : TELESTRATOR_DIM;
    ctx.lineWidth = 3;
    // An edge is only confident when BOTH endpoints are - one uncertain
    // endpoint is enough to make the whole segment uncertain.
    for (const [a, b] of POSE_CONNECTIONS) {
      if ((confident[a] && confident[b]) !== confidentPass) continue;
      ctx.beginPath();
      ctx.moveTo(points[a][0], points[a][1]);
      ctx.lineTo(points[b][0], points[b][1]);
      ctx.stroke();
    }
    ctx.fillStyle = confidentPass ? CHALK : CHALK_DIM;
    points.forEach(([x, y], i) => {
      if (confident[i] !== confidentPass) return;
      ctx.beginPath();
      ctx.arc(x, y, 4, 0, 2 * Math.PI);
      ctx.fill();
    });
  }
  // Don't leave a dash pattern on a context the flaw-callout circle below
  // (always solid) also draws into.
  ctx.setLineDash([]);

  if (priorityJoint) {
    const [leftIdx, rightIdx] = JOINT_TO_LANDMARKS[priorityJoint];
    const idx = side === 'right' ? rightIdx : leftIdx;
    const [x, y] = points[idx];
    ctx.strokeStyle = FLAG;
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.arc(x, y, 28, 0, 2 * Math.PI);
    ctx.stroke();
  }

  fs.writeFileSync(outPath, canvas.toBuffer('image/png'));
  // Only clean up a still THIS function created (`fromVideo`) - a
  // `preExtracted` stillPath is caller-owned input, not a temp file. force:
  // true, not unlinkSync: scratch-file cleanup, not a correctness step: a
  // random UUID in stillPath's own name already makes a collision
  // structurally impossible, but there's no reason cleanup itself should be
  // able to throw on an already-gone file.
  if (source.kind === 'fromVideo') fs.rmSync(stillPath, { force: true });
  return outPath;
}

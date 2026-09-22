// Concretely validates that the pipeline's outputs are sufficient to
// annotate a rendered frame: given a clip + a phase's frame landmarks +
// the coach's `priorityJoint` pick, draw the skeleton and a flaw-callout
// circle at that joint's own already-known coordinates - no re-detection,
// no guessing, pure coordinate math (see docs/PIPELINE.md §11).
//
// The geometry itself (which edges, which color, confident vs. dimmed,
// where the callout goes) lives in pipeline/src/overlay.ts's
// `buildOverlayPlan` - this file only rasterizes that plan with node-canvas.
// See that module's header comment for why: a second rasterizer
// (app/modules/pose-extractor/ios/OverlayRenderer.swift) draws the same
// plan with CoreGraphics, and neither may invent its own geometry.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import crypto from 'node:crypto';
import fs from 'node:fs';

/** Shared with OverlayRenderer.swift (see the write call below). */
export const STILL_JPEG_QUALITY = 0.8;
import { createCanvas, loadImage } from 'canvas';
import { buildOverlayPlan, OVERLAY_STYLE, type Side } from 'pipeline';

const execFileAsync = promisify(execFile);

/**
 * The Nth decoded frame, addressed by INDEX, never by a timestamp.
 *
 * `-ss <seconds>` looks equivalent and is not: ffmpeg returns the first
 * frame whose presentation time is at or AFTER the seek, so any instant
 * inside a frame's own display window lands on the NEXT frame - the
 * opposite of AVFoundation, which returns the frame containing the instant
 * (measured both ways, 2026-09-16). A landmark series counts frames the way
 * `select=eq(n,N)` does: one sequential decode, no seeking (the extractor's
 * own rule - see PoseExtractionHarness.swift). Addressing the still the same
 * way removes the question entirely, for constant and variable frame rates
 * alike, at the cost of decoding from the start of the clip.
 */
async function extractStillFrame(videoPath: string, frameIndex: number, outPath: string): Promise<void> {
  await execFileAsync('ffmpeg', [
    '-y', '-i', videoPath, '-vf', `select=eq(n\\,${frameIndex})`, '-vsync', '0', '-frames:v', '1', outPath,
  ]);
}

/** Where the raw (un-annotated) still comes from. Only `fromVideo` remains:
 * as of issue #44 attempts are rendered on-device, so the one caller that
 * handed this function an already-extracted still (the workers) is gone. */
export type StillSource = { kind: 'fromVideo'; videoPath: string; frameIndex: number };

export interface RenderAnnotatedFrameInput {
  source: StillSource;
  imageLandmarks: Array<[number, number, number, number]>;
  side: Side;
  priorityJoint: string | null;
  outPath: string;
  /** Optional clean companion, saved before any overlay is drawn. */
  cleanOutPath?: string;
}

export async function renderAnnotatedFrame({
  source,
  imageLandmarks,
  side,
  priorityJoint,
  outPath,
  cleanOutPath,
}: RenderAnnotatedFrameInput): Promise<string> {
  // Random, not derived from outPath alone: renderKeyFrameStills.ts runs
  // every phase concurrently, and a retried/re-queued job can call this
  // again for the same extraction+phase while an earlier attempt's own
  // still-in-flight ffmpeg/unlink is finishing - two invocations racing on
  // the identical intermediate filename produced a real, intermittent
  // ENOENT (one invocation's cleanup unlinking the file the other was still
  // using). Random makes a collision structurally impossible rather than
  // just unlikely.
  const stillPath = `${outPath}.${crypto.randomUUID()}.still.png`;
  await extractStillFrame(source.videoPath, source.frameIndex, stillPath);

  const image = await loadImage(stillPath);
  // Capped, and the same cap the Swift rasterizer uses: the plan's stroke
  // widths are absolute pixels, so rendering every still at one size is what
  // makes them mean the same thing (see OVERLAY_STYLE.maxRenderEdge). All
  // coordinates in the plan are normalized, so scaling needs nothing else.
  const scale = Math.min(1, OVERLAY_STYLE.maxRenderEdge / Math.max(image.width, image.height));
  const width = Math.round(image.width * scale);
  const height = Math.round(image.height * scale);
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext('2d');
  ctx.drawImage(image, 0, 0, width, height);

  if (cleanOutPath) fs.writeFileSync(cleanOutPath, canvas.toBuffer('image/jpeg', { quality: STILL_JPEG_QUALITY }));

  const plan = buildOverlayPlan(imageLandmarks, side, priorityJoint);
  const px = (point: [number, number]): [number, number] => [point[0] * width, point[1] * height];

  // Iterate the plan exactly as written - the ORDER is part of the contract
  // (pipeline/src/overlay.ts), shared with the Swift rasterizer. Adding a
  // sort, a filter or a second pass here is how the two renderers drift.
  for (const stroke of plan.strokes) {
    ctx.setLineDash(stroke.dash);
    ctx.strokeStyle = stroke.color;
    ctx.lineWidth = stroke.width;
    const [fx, fy] = px(stroke.from);
    const [tx, ty] = px(stroke.to);
    ctx.beginPath();
    ctx.moveTo(fx, fy);
    ctx.lineTo(tx, ty);
    ctx.stroke();
  }
  ctx.setLineDash([]);
  for (const dot of plan.dots) {
    ctx.fillStyle = dot.color;
    const [x, y] = px(dot.at);
    ctx.beginPath();
    ctx.arc(x, y, dot.radius, 0, 2 * Math.PI);
    ctx.fill();
  }
  for (const circle of plan.circles) {
    ctx.strokeStyle = circle.color;
    ctx.lineWidth = circle.width;
    const [x, y] = px(circle.at);
    ctx.beginPath();
    ctx.arc(x, y, circle.radius, 0, 2 * Math.PI);
    ctx.stroke();
  }

  // JPEG, matching the Swift rasterizer this mirrors (OverlayRenderer.swift)
  // and supabase-client/src/paths.ts's `renderedFramePath` - both draw an
  // opaque flattened composite with no transparency to lose, so PNG's
  // lossless encoding bought nothing but bytes.
  // 0.8, not 0.9: measured on a real 720x1280 reference frame, 83 KB vs 122
  // KB for output that is indistinguishable at the size a card renders. Keep
  // in step with OverlayRenderer.swift's compression quality - the two
  // rasterizers are meant to produce the same still.
  fs.writeFileSync(outPath, canvas.toBuffer('image/jpeg', { quality: STILL_JPEG_QUALITY }));
  // force: true, not unlinkSync: scratch-file cleanup, not a correctness
  // step - a random UUID in stillPath's own name already makes a collision
  // structurally impossible, but there's no reason cleanup itself should be
  // able to throw on an already-gone file.
  fs.rmSync(stillPath, { force: true });
  return outPath;
}

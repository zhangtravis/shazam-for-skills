// Draw the extracted skeleton back onto the real video frames it came from.
//
//   npx tsx scripts/overlayFrames.ts <video> <landmarks.json> 760 850 940
//
// Answers the one question no numeric check answers reliably: IS THE PIPELINE
// TRACKING THE PERSON YOU THINK IT IS? MediaPipe Pose returns exactly one
// person and does not track identity across frames, so in any footage with a
// second body the extraction can be of the wrong one - and it returns
// confident landmarks either way (docs/PIPELINE.md 4.2). A per-frame
// "teleport" check does NOT catch this: measured on a real two-person clip,
// the tracked body slid from one person to the other over ~20 frames at
// 0.036 of frame width per frame, under any sane per-frame threshold.
//
// Look at the pictures. That is the check.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { createCanvas, loadImage } from 'canvas';
import { frameToSeconds, parseFrameRate } from './clipScreening';

const execFileAsync = promisify(execFile);
const [video, landmarksPath, ...frameArgs] = process.argv.slice(2);
if (!video || !landmarksPath || frameArgs.length === 0) {
  throw new Error('usage: overlayFrames.ts <video> <landmarks.json> <frame> [frame...]');
}
const outDir = process.env.OVERLAY_OUT ?? path.join(path.dirname(landmarksPath), 'overlay');
fs.mkdirSync(outDir, { recursive: true });

const raw = JSON.parse(fs.readFileSync(landmarksPath, 'utf8'));
const results = (raw.results ?? raw) as Array<{ detected: boolean; image?: number[][] }>;

async function main(): Promise<void> {
  // Frame index -> timestamp needs the video's REAL frame rate, not an assumed
  // one. The Mac harness once hardcoded 24fps and mislabelled every 30fps clip.
  const probe = await execFileAsync('ffprobe', ['-v', 'error', '-select_streams', 'v:0',
    '-show_entries', 'stream=r_frame_rate', '-of', 'default=nw=1:nk=1', video]);
  const fps = parseFrameRate(probe.stdout);

  // Torso and limbs only - enough to tell two bodies apart at a glance.
  const CONNECTIONS: Array<[number, number]> = [
    [11, 12], [11, 13], [13, 15], [12, 14], [14, 16],
    [11, 23], [12, 24], [23, 24], [23, 25], [25, 27], [24, 26], [26, 28],
  ];

  for (const arg of frameArgs) {
    const frame = Number(arg);
    const still = path.join(outDir, `frame_${frame}.png`);
    await execFileAsync('ffmpeg', ['-v', 'error', '-ss', frameToSeconds(frame, fps).toFixed(4), '-i', video,
      '-frames:v', '1', still, '-y']);

    const entry = results[frame];
    const image = await loadImage(still);
    const canvas = createCanvas(image.width, image.height);
    const ctx = canvas.getContext('2d');
    ctx.drawImage(image, 0, 0);

    if (!entry?.detected || !entry.image) {
      console.log(`f${frame}: NO DETECTION`);
    } else {
      const lm = entry.image;
      const px = (p: number[]) => [p[0]! * image.width, p[1]! * image.height] as const;
      ctx.strokeStyle = '#FF3B30';
      ctx.lineWidth = Math.max(3, image.width / 320);
      for (const [a, b] of CONNECTIONS) {
        const [ax, ay] = px(lm[a]!), [bx, by] = px(lm[b]!);
        ctx.beginPath(); ctx.moveTo(ax, ay); ctx.lineTo(bx, by); ctx.stroke();
      }
      ctx.fillStyle = '#FFD447';
      for (const p of lm) { const [x, y] = px(p); ctx.beginPath(); ctx.arc(x, y, ctx.lineWidth, 0, Math.PI * 2); ctx.fill(); }
      const hipX = (lm[23]![0] + lm[24]![0]) / 2, hipY = (lm[23]![1] + lm[24]![1]) / 2;
      console.log(`f${frame}: hip=(${hipX.toFixed(3)}, ${hipY.toFixed(3)})`);
    }
    const out = path.join(outDir, `overlay_${frame}.png`);
    fs.writeFileSync(out, canvas.toBuffer('image/png'));
    console.log(`  ${out}`);
  }
}

main();

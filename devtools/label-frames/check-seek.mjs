// Reproducible check that the labelling tool shows the frame it claims to.
//
//   node devtools/label-frames/check-seek.mjs <frame-list.json> <video> [<video> ...]
//
// For every listed frame it grabs what the tool's <video> displays (drawn to a
// canvas) and compares it with the frames tracker.video.frames() decodes at
// idx-1, idx and idx+1. Mean absolute difference (0-255, 48x48 grayscale) must be
// lowest against idx. Needs Google Chrome (bundled Chromium lacks H.264/HEVC) and
// the repo-root Playwright. Run it from the repo root (or a worktree).
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '..', '..');
// Playwright lives in the main checkout's node_modules; a worktree may not have its own.
const require = createRequire(path.join(process.env.PLAYWRIGHT_ROOT ?? repo, 'package.json'));
const { chromium } = require('playwright');

const THUMB = 48;
const NOISE_SLACK = 0.1; // MAD units; resampling noise between identical-looking frames
const SETTLE_MS = 250; // let the compositor present the seeked frame

const [listPath, ...videos] = process.argv.slice(2);
if (!listPath || videos.length === 0) {
  console.error('usage: node check-seek.mjs <frame-list.json> <video>...');
  process.exit(2);
}
const list = JSON.parse(readFileSync(listPath, 'utf8'));

const mad = (a, b) => a.reduce((sum, v, i) => sum + Math.abs(v - b[i]), 0) / a.length;

const browser = await chromium.launch({ channel: 'chrome' });
let failures = 0;
for (const video of videos) {
  const id = path.basename(video).replace(/\.[^.]+$/, '');
  const clip = list.clips.find((c) => c.id === id);
  if (!clip) throw new Error(`no clip ${id} in ${listPath}`);
  const indices = clip.frames.map((f) => f.frameIdx);
  const decoded = JSON.parse(
    execFileSync(
      'uv',
      ['run', '--project', path.join(repo, 'tracker'), 'python', path.join(here, 'decode_frames.py'), video, indices.join(',')],
      { maxBuffer: 1 << 28 },
    ).toString(),
  );

  const page = await browser.newPage();
  await page.goto(pathToFileURL(path.join(here, 'index.html')).href);
  await page.setInputFiles('#frameListFile', listPath);
  await page.setInputFiles('#videoFile', video);
  await page.waitForSelector('#work:not([hidden])');
  console.log(`\n${id}  (halfFrameMs ${clip.halfFrameMs?.toFixed(2)})`);
  for (let i = 0; i < clip.frames.length; i++) {
    const idx = clip.frames[i].frameIdx;
    await page.waitForFunction(
      (want) => document.getElementById('frameInfo').textContent.includes(`(index ${want})`),
      idx,
    );
    await page.waitForTimeout(SETTLE_MS);
    const shown = await page.evaluate((size) => {
      const v = document.getElementById('video');
      // Halve repeatedly (smoothed) so the result approximates a box filter like the
      // Python side; one big drawImage aliases and swamps the frame-to-frame signal.
      let src = v;
      let w = v.videoWidth;
      let h = v.videoHeight;
      while (w > size * 2 || h > size * 2) {
        const step = document.createElement('canvas');
        step.width = Math.max(size, Math.ceil(w / 2));
        step.height = Math.max(size, Math.ceil(h / 2));
        const sg = step.getContext('2d');
        sg.imageSmoothingQuality = 'high';
        sg.drawImage(src, 0, 0, step.width, step.height);
        src = step;
        w = step.width;
        h = step.height;
      }
      const c = document.createElement('canvas');
      c.width = c.height = size;
      const g = c.getContext('2d');
      g.imageSmoothingQuality = 'high';
      g.drawImage(src, 0, 0, size, size);
      const px = g.getImageData(0, 0, size, size).data;
      const gray = [];
      for (let p = 0; p < px.length; p += 4) gray.push(Math.round(0.299 * px[p] + 0.587 * px[p + 1] + 0.114 * px[p + 2]));
      return gray;
    }, THUMB);
    const d = (j) => (decoded[String(j)] ? mad(shown, decoded[String(j)]) : NaN);
    const [prev, same, next] = [d(idx - 1), d(idx), d(idx + 1)];
    // How different the decoded neighbours are from the decoded frame itself. When
    // the source repeats frames (idx == idx+1) the browser cannot tell them apart,
    // so a neighbour may tie or edge ahead by up to that noise floor, never more.
    const gapPrev = mad(decoded[String(idx)], decoded[String(idx - 1)]);
    const gapNext = mad(decoded[String(idx)], decoded[String(idx + 1)]);
    const slack = (gap) => Math.min(NOISE_SLACK, gap / 2);
    const ok = same < prev - slack(gapPrev) && same <= next + slack(gapNext);
    if (!ok) failures++;
    console.log(
      `  frame ${idx}: MAD vs idx-1 ${prev.toFixed(2)} | idx ${same.toFixed(2)} | idx+1 ${next.toFixed(2)}` +
        `   (decoded gaps: -1 ${gapPrev.toFixed(2)}, +1 ${gapNext.toFixed(2)})  ${ok ? 'OK' : 'WRONG FRAME'}`,
    );
    if (i < clip.frames.length - 1) await page.click('#next');
  }
  await page.close();
}
await browser.close();
process.exit(failures ? 1 : 0);

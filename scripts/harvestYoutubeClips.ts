// Stage 1 (SEARCH/DOWNLOAD) of issue #36's reference-clip harvest pipeline - search YouTube
// (or fetch a specific URL) via yt-dlp, download candidates locally, and write a manifest
// mapping each file back to its source URL. That manifest is #36's first acceptance item:
// "A committed, reproducible manifest maps each harvested clip to its source URL and time
// range" - "committed" meaning the manifest.json, never the video itself (see below).
//
// Deliberately NOT the rest of #36 (scene segmentation, low-fps MediaPipe scoring, automatic
// selection) - those stages need real design work (#36 itself says stage 5, "which clips are
// gold standard", has no oracle yet). This just gets candidate footage onto disk so a human
// can look at it.
//
// Usage:
//   npx tsx harvestYoutubeClips.ts "tennis serve slow motion form"
//   npx tsx harvestYoutubeClips.ts "tennis serve slow motion form" --limit 8 --out tennis-serve
//   npx tsx harvestYoutubeClips.ts https://youtube.com/watch?v=... --out tennis-serve
//
// A bare query (no --out) is slugified into its own folder under harvest-inbox/, so different
// searches never collide. A URL passed directly downloads just that one video.
//
// Requires the yt-dlp venv: from youtube-harvest/, `uv venv --python 3.12 && uv pip install -e .`
// (see youtube-harvest/README.md). ffmpeg/ffprobe (already a repo-wide dependency - probeVideo.ts
// uses ffprobe) handle muxing.
//
// Output lands in scripts/harvest-inbox/<label>/ - gitignored, raw and UNREVIEWED. This is NOT
// scripts/reference-inbox/: nothing here is curated, and nothing here should be pointed at
// `ingest-references-ios` directly. Watch the clips, and only then hand-copy the ones that are
// actually usable into reference-inbox/<skillId>/ per docs/GENERATING-REFERENCE-CLIPS.md - same
// "your eyes are the only quality check" rule that already applies to Flow-generated clips.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { YT_DLP_FORMAT_SELECTOR, isDeviceDecodable } from './harvestFormat';

const execFileAsync = promisify(execFile);

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.join(HERE, '..');
const YT_DLP = path.join(REPO_ROOT, 'youtube-harvest', '.venv', 'bin', 'yt-dlp');

const args = process.argv.slice(2);
const flagIndex = (flag: string) => args.indexOf(flag);

function flagValue(flag: string): string | null {
  const i = flagIndex(flag);
  return i === -1 ? null : args[i + 1] ?? null;
}

const target = args.find((a) => !a.startsWith('--'));
const LIMIT = Number(flagValue('--limit') ?? '5');
const OUT_LABEL = flagValue('--out') ?? slugify(target ?? 'untitled');

function slugify(s: string): string {
  return s
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60) || 'untitled';
}

function isUrl(s: string): boolean {
  return /^https?:\/\//.test(s);
}

interface HarvestManifestEntry {
  id: string;
  title: string;
  url: string;
  uploader: string | null;
  durationSeconds: number | null;
  localFile: string;
  /** Recorded so a clip that slipped through as AV1 is traceable after the fact, not just
   *  at download time - see harvestFormat.ts. */
  vcodec: string | null;
  query: string;
  downloadedAt: string;
}

async function main() {
  if (!target) {
    console.error('Usage: npx tsx harvestYoutubeClips.ts "<search query>" [--limit N] [--out <label>]');
    console.error('       npx tsx harvestYoutubeClips.ts <video URL> [--out <label>]');
    process.exit(1);
  }
  if (!fs.existsSync(YT_DLP)) {
    throw new Error(
      `yt-dlp not found at ${YT_DLP} - set up the venv first: ` +
        `cd youtube-harvest && uv venv --python 3.12 && uv pip install -e . (see youtube-harvest/README.md)`,
    );
  }

  const outDir = path.join(HERE, 'harvest-inbox', OUT_LABEL);
  fs.mkdirSync(outDir, { recursive: true });

  const source = isUrl(target) ? target : `ytsearch${LIMIT}:${target}`;
  console.log(`source: ${source}`);
  console.log(`output: ${path.relative(REPO_ROOT, outDir)}/\n`);

  const ytArgs = [
    source,
    '--no-playlist',
    '--ignore-errors', // one unavailable/region-locked result in a search batch shouldn't
                        // sink the rest - see the manifest-write guard below for the other
                        // half of this: even a hard exec failure must not skip it either.
    '-f', YT_DLP_FORMAT_SELECTOR,
    '--merge-output-format', 'mp4',
    '--write-info-json',
    '--no-write-thumbnail',
    '-o', path.join(outDir, '%(id)s.%(ext)s'),
  ];
  if (isUrl(target)) {
    // A single URL - --max-downloads would still apply to e.g. a channel URL, so cap it too.
    ytArgs.push('--max-downloads', String(LIMIT));
  }

  // yt-dlp can still exit non-zero on things --ignore-errors doesn't cover (e.g. a genuinely
  // malformed query). Whatever DID land on disk before that point is real and should still
  // make it into the manifest, so a hard failure here is logged, not thrown.
  try {
    const { stdout, stderr } = await execFileAsync(YT_DLP, ytArgs, { maxBuffer: 1024 * 1024 * 64 });
    console.log(stdout);
    if (stderr) console.error(stderr);
  } catch (e) {
    const err = e as { stdout?: string; stderr?: string; message: string };
    if (err.stdout) console.log(err.stdout);
    console.error(`yt-dlp exited with an error (continuing to salvage whatever downloaded) - ${err.message.split('\n')[0]}`);
  }

  const infoFiles = fs.readdirSync(outDir).filter((f) => f.endsWith('.info.json'));
  const manifest: HarvestManifestEntry[] = [];
  for (const infoFile of infoFiles) {
    const info = JSON.parse(fs.readFileSync(path.join(outDir, infoFile), 'utf8'));
    const stem = infoFile.replace(/\.info\.json$/, '');
    const localFile = fs.readdirSync(outDir).find((f) => f.startsWith(`${stem}.`) && !f.endsWith('.info.json'));
    if (!localFile) continue;
    manifest.push({
      id: info.id,
      title: info.title,
      url: info.webpage_url ?? info.original_url ?? target,
      uploader: info.uploader ?? null,
      durationSeconds: info.duration ?? null,
      localFile,
      vcodec: info.vcodec ?? null,
      query: target,
      downloadedAt: new Date().toISOString(),
    });
  }

  const manifestPath = path.join(outDir, 'manifest.json');
  const existing: HarvestManifestEntry[] = fs.existsSync(manifestPath)
    ? JSON.parse(fs.readFileSync(manifestPath, 'utf8'))
    : [];
  const byId = new Map(existing.map((e) => [e.id, e]));
  for (const e of manifest) byId.set(e.id, e);
  fs.writeFileSync(manifestPath, JSON.stringify([...byId.values()], null, 2));

  console.log(`\n${manifest.length} clip(s) downloaded this run, ${byId.size} total in manifest.`);
  console.log(`manifest: ${path.relative(REPO_ROOT, manifestPath)}`);
  const undecodable = manifest.filter((e) => !isDeviceDecodable(e.vcodec));
  if (undecodable.length > 0) {
    // Loud, not fatal: the files are on disk and a human may still want them. What must not
    // happen is this passing unremarked, since the failure would otherwise surface on-device.
    console.error(`\nWARNING: ${undecodable.length} clip(s) are NOT H.264 and may fail to decode`);
    console.error(`on-device (AVFoundation, ADR 0015). Re-encode before using them as references:`);
    for (const e of undecodable) {
      console.error(`  ${e.localFile} (${e.vcodec ?? 'unknown codec'})`);
    }
    console.error(`  ffmpeg -i <in>.mp4 -c:v libx264 -crf 18 -preset slow -an <out>.mp4`);
  }

  console.log(`\nUNREVIEWED - watch these before treating any of them as reference-grade. Move the`);
  console.log(`ones that are actually usable into scripts/reference-inbox/<skillId>/ by hand.`);
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});

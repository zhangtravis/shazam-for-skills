// Cut one repetition out of a long source video into scripts/reference-inbox/<skill>/.
// The human half of Phase 1 in .claude/skills/adding-a-movement: a harvested
// video holds several reps, intro cards and often a second person, and only a
// person watching it can say which range is one clean repetition.
//
//   # look at a candidate crop before committing to it
//   npx tsx scripts/cutSegment.ts <video> --at 12.5 --crop 820:720:0:0 --preview
//
//   # cut it
//   npx tsx scripts/cutSegment.ts <video> --start 11.7 --end 15.8 \
//       --skill volleyball-spike --out torq-spike-a [--crop 820:720:0:0]
//
// --crop is W:H:X:Y in PIXELS, origin top-left, and exists for one reason:
// MediaPipe Pose returns ONE person with no identity tracking, so a second
// body anywhere in frame can silently capture the extraction (measured on
// Dd81zHyH8QU: the tracked hip drifted onto the standing instructor across
// f680-940 while the spiker jumped). Cropping the other body out of frame is
// the fix. Cropping changes normalization, so crop the SAME way for every
// clip of a movement, or the band pools clips measured on different framings.
//
// Always re-encodes. `-c copy` cuts on the nearest keyframe instead of the
// frame asked for, which silently shifts the range and can leave a seam mid
// motion that phase detection reads as a real reversal.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { parseCropSpec, segmentDuration } from './clipScreening';

const execFileAsync = promisify(execFile);
const HERE = path.dirname(fileURLToPath(import.meta.url));

const args = process.argv.slice(2);
const source = args[0];
const flag = (name: string) => { const i = args.indexOf(name); return i === -1 ? undefined : args[i + 1]; };
const has = (name: string) => args.includes(name);

if (!source || !fs.existsSync(source)) {
  throw new Error('usage: cutSegment.ts <video> --start S --end E --skill <id> --out <name> [--crop W:H:X:Y]\n' +
                  '       cutSegment.ts <video> --at S [--crop W:H:X:Y] --preview');
}
const crop = flag('--crop');
if (crop !== undefined) parseCropSpec(crop);   // throws with the exact reason
const vf = crop ? [`crop=${crop}`] : [];

async function main(): Promise<void> {
  /** A still from the middle of a candidate range, so a crop can be judged
   * before a clip is cut with it. */
  if (has('--preview')) {
    const at = flag('--at') ?? flag('--start');
    if (at === undefined) throw new Error('--preview needs --at <seconds> (or --start)');
    const out = path.join(HERE, 'preview.png');  // scripts/, not the repo root
    await execFileAsync('ffmpeg', ['-v', 'error', '-ss', at, '-i', source, '-frames:v', '1',
      ...(vf.length ? ['-vf', vf.join(',')] : []), out, '-y']);
    console.log(out);
    process.exit(0);
  }

  const start = flag('--start');
  const end = flag('--end');
  const skill = flag('--skill');
  const name = flag('--out');
  if (!start || !end || !skill || !name) throw new Error('--start, --end, --skill and --out are all required');
  const { seconds: duration, warning } = segmentDuration(Number(start), Number(end));
  if (warning) console.warn(`WARNING: ${warning}`);

  const outDir = path.join(HERE, 'reference-inbox', skill);
  fs.mkdirSync(outDir, { recursive: true });
  const outFile = path.join(outDir, `${name}.mp4`);
  if (fs.existsSync(outFile)) throw new Error(`${outFile} already exists - pick another --out name or delete it first`);

  await execFileAsync('ffmpeg', ['-v', 'error', '-ss', start, '-i', source, '-t', String(duration),
    ...(vf.length ? ['-vf', vf.join(',')] : []),
    '-an',                       // audio is dead weight; nothing downstream reads it
    '-c:v', 'libx264', '-preset', 'medium', '-crf', '18', '-pix_fmt', 'yuv420p',
    outFile, '-y']);

  /** The sidecar `.txt` ingest reads into video_clips.generation. For harvested
   * (not generated) footage the useful provenance is the source URL and the
   * range it was cut from - without it, "which clip is this?" is unanswerable
   * once the file is archived. */
  const manifestPath = path.join(path.dirname(source), 'manifest.json');
  let provenance = `source: ${path.basename(source)}`;
  if (fs.existsSync(manifestPath)) {
    const entry = (JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as Array<Record<string, string>>)
      .find((c) => c.localFile === path.basename(source));
    if (entry) provenance = `source: ${entry.url}\ntitle: ${entry.title}`;
  }
  fs.writeFileSync(path.join(outDir, `${name}.txt`),
    `cohort: unknown\n${provenance}\nrange: ${start}s..${end}s${crop ? `\ncrop: ${crop}` : ''}\n` +
    `prompt: harvested real footage, not generated - see docs/GENERATING-REFERENCE-CLIPS.md\n`);

  const probe = await execFileAsync('ffprobe', ['-v', 'error', '-select_streams', 'v:0',
    '-count_frames', '-show_entries', 'stream=width,height,r_frame_rate,nb_read_frames',
    '-of', 'default=nw=1:nk=1', outFile]);
  console.log(`${outFile}\n  ${probe.stdout.trim().split('\n').join(' · ')}`);
}

main();

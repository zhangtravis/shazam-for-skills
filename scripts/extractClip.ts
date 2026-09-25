// Extract one clip's landmarks through the PRODUCTION extractor - the
// MediaPipe iOS SDK, running mac-reference-harness/ in the Simulator
// (docs/decisions/0015-on-device-ios-extraction.md).
//
//   npm run extract-clip --workspace scripts -- <clip.mp4> --out <clip.json> [--num-poses 3]
//
// This is the screening/fixture counterpart to `ingest-references-ios`, which
// does the same extraction plus upload and band rebuild. Use this one while
// deciding whether a clip is usable at all.
//
// Replaces `extractor/extract_poses.py` for every purpose. That Python path
// still exists and still runs, but it is not the extractor the product uses,
// so a fixture or a screening decision made with it is evidence about a
// different piece of software than the one shipping.
//
// Slower than Python per clip (an Xcode build plus a Simulator cycle, tens of
// seconds) - and `--out` is written only once the whole clip is done. Pass
// several clips in one go where you can; the build is the expensive part.
import fs from 'node:fs';
import path from 'node:path';
import { extractClipsLandmarksIOS } from './iosExtraction';

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const flag = (name: string) => { const i = args.indexOf(name); return i === -1 ? undefined : args[i + 1]; };
  const clips = args.filter((a, i) => !a.startsWith('--') && (i === 0 || !args[i - 1]!.startsWith('--')));
  if (clips.length === 0) {
    throw new Error('usage: extractClip.ts <clip.mp4> [more.mp4...] [--out <clip.json>] [--out-dir <dir>] [--num-poses 3]');
  }
  for (const clip of clips) {
    if (!fs.existsSync(clip)) throw new Error(`extractClip: no such file ${clip}`);
  }
  const out = flag('--out');
  const outDir = flag('--out-dir');
  if (clips.length > 1 && out) throw new Error('extractClip: --out names one file; use --out-dir for several clips');

  const results = await extractClipsLandmarksIOS(clips, {
    numPoses: flag('--num-poses') ? Number(flag('--num-poses')) : undefined,
    onDiagnostic: (line) => console.log(`[extract] ${line}`),
  });

  results.forEach((result, i) => {
    const detected = result.frames.filter((f) => f.detected).length;
    console.log(
      `${path.basename(clips[i]!)}: ${detected}/${result.frames.length} frames detected ` +
        `(${result.width}x${result.height} @ ${result.fps.toFixed(3)}fps)`,
    );
    const target = out ?? path.join(outDir ?? path.dirname(clips[i]!), `${path.basename(clips[i]!, path.extname(clips[i]!))}.landmarks.json`);
    // The same envelope every other extraction in this repo writes, so
    // probeMovement.ts / overlayFrames.ts / the pipeline fixtures all read it
    // without knowing which extractor produced it.
    fs.writeFileSync(target, JSON.stringify({
      width: result.width, height: result.height, fps: result.fps,
      frameCount: result.frames.length, results: result.frames,
    }));
    console.log(`  -> ${target}`);
  });
}

main();

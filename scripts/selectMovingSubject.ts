// Turn a multi-pose extraction into a single-pose one carrying the person who
// actually moved.
//
//   extractor/.venv/bin/python extractor/extract_poses.py clip.mp4 \
//     --num-poses 3 --out clip.multi.json
//   npx tsx scripts/selectMovingSubject.ts clip.multi.json --out clip.json
//
// Why this exists: MediaPipe Pose picks one person per frame with no identity
// and no way to say which, so footage with a coach, a setter or a defender in
// shot can silently produce an extraction OF THE BYSTANDER - full detection,
// clean continuity, and the athlete's jump absent from the data. See
// pipeline/src/subject.ts for the association and scoring, and the skill's
// references/traps.md for the measured cases.
//
// Prints every track it found, not just the winner: if the athlete did not win
// by a clear margin, that is something to look at before trusting the output.
import fs from 'node:fs';
import { buildTracks, framesForTrack, posesIn, selectMovingTrack, type MultiPoseFrame } from 'pipeline';

function main(): void {
  const args = process.argv.slice(2);
  const input = args[0];
  const flag = (name: string) => { const i = args.indexOf(name); return i === -1 ? undefined : args[i + 1]; };
  if (!input || !fs.existsSync(input)) {
    throw new Error('usage: selectMovingSubject.ts <multipose.json> [--out <single.json>] [--track N] [--by speed|vertical|path] [--min-coverage 0.1] [--max-link 0.12] [--max-gap 8]');
  }

  const raw = JSON.parse(fs.readFileSync(input, 'utf8'));
  const frames = (raw.results ?? raw) as MultiPoseFrame[];
  const options = {
    maxLinkDistance: flag('--max-link') ? Number(flag('--max-link')) : undefined,
    maxGapFrames: flag('--max-gap') ? Number(flag('--max-gap')) : undefined,
    minCoverage: flag('--min-coverage') ? Number(flag('--min-coverage')) : undefined,
    rankBy: flag('--by') as 'speed' | 'vertical' | 'path' | undefined,
  };

  const detected = frames.filter((f) => posesIn(f).length > 0).length;
  const multi = frames.filter((f) => posesIn(f).length > 1).length;
  console.log(`${frames.length} frames · ${detected} with a pose · ${multi} with more than one`);
  if (multi === 0) {
    console.log('WARNING: no frame holds more than one pose. Either the footage really has one person,');
    console.log('         or it was extracted without --num-poses and there is nothing here to choose between.');
  }

  const tracks = buildTracks(frames, options);
  console.log(`\n${tracks.length} track(s), most movement first:`);
  console.log(`  ${'id'.padStart(3)} ${'frames'.padStart(7)} ${'cover'.padStart(6)} ${'path'.padStart(8)} ${'vertical'.padStart(9)}  span`);
  for (const track of tracks) {
    const coverage = detected ? track.frameCount / detected : 0;
    console.log(
      `  ${String(track.id).padStart(3)} ${String(track.frameCount).padStart(7)} ${(coverage * 100).toFixed(0).padStart(5)}% ` +
      `${track.pathLength.toFixed(3).padStart(8)} ${track.verticalRange.toFixed(3).padStart(9)}  f${track.firstFrame}-${track.lastFrame}`,
    );
  }

  // `--track N` overrides the choice, for looking at a runner-up with
  // overlayFrames.ts when the margin was not decisive.
  const forced = flag('--track');
  const chosen = forced === undefined
    ? selectMovingTrack(frames, options)
    : tracks.find((t) => t.id === Number(forced)) ?? null;
  if (!chosen) {
    throw new Error(forced === undefined
      ? 'no pose was detected anywhere in this extraction - nothing to select'
      : `no track with id ${forced} (ids: ${tracks.map((t) => t.id).join(', ')})`);
  }
  const runnerUp = tracks.find((t) => t.id !== chosen.id);
  console.log(`\nchosen: track ${chosen.id} (path ${chosen.pathLength.toFixed(3)}, vertical ${chosen.verticalRange.toFixed(3)})`);
  if (runnerUp && chosen.pathLength < runnerUp.pathLength * 2) {
    console.log(`  WARNING: track ${runnerUp.id} moved nearly as much (${runnerUp.pathLength.toFixed(3)}).`);
    console.log('           Verify with overlayFrames.ts before using this - the margin is not decisive.');
  }

  const out = flag('--out');
  if (!out) { console.log('\n(no --out given, nothing written)'); return; }
  const selected = framesForTrack(frames, chosen);
  fs.writeFileSync(out, JSON.stringify({ ...raw, results: selected }));
  const kept = selected.filter((f) => f.detected).length;
  console.log(`\n${out}\n  ${kept}/${selected.length} frames carry the chosen person`);
}

main();

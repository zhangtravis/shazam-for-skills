// Phase 2 instrument for adding a movement: look at what a clip's signals
// actually do, before any skill file exists to declare them.
//
//   npx tsx probeMovement.ts <landmarks.json> [--skill <skill.json>]
//                            [--windows 9,13,17,21,25,31,41] [--from N --to M]
//
// Three questions, in the order Phase 2 asks them:
//   1. Is this clip usable at all?      -> detection rate + body continuity
//   2. What do the signals do?          -> per-signal extrema and their frames
//   3. Which smoothing window works?    -> phase sweep, if a draft skill is passed
import { readFileSync } from 'node:fs';
import { continuityReport } from './clipScreening';
import {
  MEASUREMENTS,
  extractFeatureSeries,
  analyzeReferenceClip,
  type FrameLandmarks,
  type LateralityConfig,
  type SkillDefinition,
} from 'pipeline';

const args = process.argv.slice(2);
const landmarksPath = args[0];
if (!landmarksPath) throw new Error('usage: probeMovement.ts <landmarks.json> [--skill <skill.json>] [--windows a,b,c] [--from N --to M]');
const flag = (name: string) => { const i = args.indexOf(name); return i === -1 ? undefined : args[i + 1]; };

const raw = JSON.parse(readFileSync(landmarksPath, 'utf8'));
const all = (raw.results ?? raw) as FrameLandmarks[];
const from = Number(flag('--from') ?? 0);
const to = Number(flag('--to') ?? all.length);
const frames = all.slice(from, to);
const windows = (flag('--windows') ?? '9,13,17,21,25,31,41').split(',').map(Number);
const skillPath = flag('--skill');

const detected = frames.filter((f) => f.detected);
console.log(`\n=== ${landmarksPath} [${from}..${to}) ===`);
console.log(`frames ${frames.length} · detected ${detected.length} (${((100 * detected.length) / frames.length).toFixed(1)}%)`);

// --- 1. Body continuity -----------------------------------------------------
// See clipScreening.ts's continuityReport for what this can and CANNOT prove.
// The short version: it catches a hard jump between two bodies, it does not
// catch a slow one, and only overlayFrames.ts settles which person was
// tracked.
const TELEPORT = 0.05;
const continuity = continuityReport(frames, { teleportThreshold: TELEPORT, frameOffset: from });
console.log(`\ncontinuity: median hip step ${continuity.medianStep.toFixed(4)} · ${continuity.teleports.length} frame(s) over ${TELEPORT}`);
console.log(`  worst: ${continuity.worst.map((j) => `f${j.frame}=${j.dist.toFixed(3)}`).join(' ')}`);
if (continuity.xRange) {
  console.log(`  hip x range ${continuity.xRange[0].toFixed(3)}..${continuity.xRange[1].toFixed(3)} (travel ${continuity.travelX.toFixed(3)} of frame width)`);
  if (continuity.travelX > 0.15) {
    console.log(`  NOTE: the athlete crosses the frame. Image-x displacement metrics measure where he ran,`);
    console.log(`        not how he moved, and torsoLengthImage drifts with distance from camera.`);
  }
}
console.log(`  a clean continuity report is NOT proof the right person was tracked - run overlayFrames.ts`);

// --- 2. What every available signal does ------------------------------------
const signalNames = Object.keys(MEASUREMENTS);
const series = extractFeatureSeries(frames, 'right', {
  frameSignals: signalNames.map((fn) => ({ name: fn, fn })),
});
console.log(`\nsignals (side=right, unsmoothed):`);
console.log(`  ${'name'.padEnd(24)} ${'min'.padStart(9)} @f  ${'max'.padStart(9)} @f  ${'mean'.padStart(9)}`);
for (const name of signalNames) {
  const pts = series.map((f, i) => (f ? { i: i + from, v: f.values[name]! } : null)).filter(Boolean) as { i: number; v: number }[];
  if (!pts.length) continue;
  const lo = pts.reduce((a, b) => (b.v < a.v ? b : a));
  const hi = pts.reduce((a, b) => (b.v > a.v ? b : a));
  const mean = pts.reduce((s, p) => s + p.v, 0) / pts.length;
  console.log(`  ${name.padEnd(24)} ${lo.v.toFixed(4).padStart(9)} @${String(lo.i).padEnd(4)} ${hi.v.toFixed(4).padStart(9)} @${String(hi.i).padEnd(4)} ${mean.toFixed(4).padStart(9)}`);
}

// --- 2b. Coarse trace -------------------------------------------------------
// A movement is segmented by eye off a signal trace. Printing one here means
// the segmentation step does not need a separate throwaway script - and a
// long source video (an instructional clip with several reps) has to be cut
// into single repetitions before anything downstream is meaningful.
const traceSignal = flag('--trace');
if (traceSignal) {
  const step = Number(flag('--step') ?? 10);
  const pts = series.map((f, i) => (f ? { i: i + from, v: f.values[traceSignal]! } : null)).filter(Boolean) as { i: number; v: number }[];
  if (!pts.length) throw new Error(`--trace "${traceSignal}" is not a known measurement: ${signalNames.join(', ')}`);
  const lo = Math.min(...pts.map((p) => p.v));
  const hi = Math.max(...pts.map((p) => p.v));
  const BARS = '.:-=+*#%@';
  console.log(`\ntrace ${traceSignal} every ${step} frames (${lo.toFixed(3)} .. ${hi.toFixed(3)}):`);
  for (let s = 0; s < pts.length; s += step * 50) {
    const row = pts.slice(s, s + step * 50).filter((_, k) => k % step === 0);
    if (!row.length) break;
    const bars = row.map((p) => BARS[Math.min(BARS.length - 1, Math.floor(((p.v - lo) / (hi - lo || 1)) * BARS.length))]).join('');
    console.log(`  f${String(row[0]!.i).padStart(5)}  ${bars}`);
  }
}

// --- 3. Smoothing-window sweep ----------------------------------------------
// 9 is basketball's number, sized for a ~1.7s free throw at 24fps. Golf needed
// 25. Pick from the middle of whatever plateau this prints, not one step from
// the cliff.
if (skillPath) {
  const skill = JSON.parse(readFileSync(skillPath, 'utf8')) as SkillDefinition;
  console.log(`\nwindow sweep for ${skill.id}:`);
  for (const w of windows) {
    const withWindow: SkillDefinition = {
      ...skill,
      phases: skill.phases.map((p) => ({ ...p, params: { ...(p.params ?? {}), window: w } })),
    };
    try {
      const a = analyzeReferenceClip(frames, skill.laterality as LateralityConfig, withWindow);
      const phases = Object.entries(a.phases).map(([k, v]) => `${k}=${v}`).join(' ');
      console.log(`  w=${String(w).padEnd(3)} ${phases}`);
    } catch (err) {
      console.log(`  w=${String(w).padEnd(3)} THREW: ${(err as Error).message.slice(0, 100)}`);
    }
  }
  const chosen = Number(flag('--window') ?? windows[Math.floor(windows.length / 2)]);
  const withWindow: SkillDefinition = {
    ...skill,
    phases: skill.phases.map((p) => ({ ...p, params: { ...(p.params ?? {}), window: chosen } })),
  };
  const a = analyzeReferenceClip(frames, skill.laterality as LateralityConfig, withWindow);
  console.log(`\nmetrics @w=${chosen} (side=${a.side}, fps=${a.fps}, lateralityConfident=${a.lateralityConfident}):`);
  for (const [name, m] of Object.entries(a.metrics)) {
    console.log(`  ${name.padEnd(24)} ${String((m as { value: number }).value.toFixed(4)).padStart(10)}`);
  }
}
console.log('');

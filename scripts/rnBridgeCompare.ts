// Isolates what the RN/Expo bridge itself contributes on top of the
// already-measured pure-Swift-harness numbers (see /ondevice-parity-findings.md).
// Compares the SAME PoseExtractionHarness.swift code's output, invoked two
// ways: directly from a plain iOS app (docs/ondevice-parity/swift-harness/,
// results in scripts/output/ondevice-parity/iphone15/) vs. through a real
// Expo Native Module bridge (docs/ondevice-parity/rn-harness/, results in
// scripts/output/ondevice-parity/rn/). Both ran on the same simulator
// (iPhone 15) in the same session. Also reports RN-vs-Python for completeness.
//
// Run: npx tsx rnBridgeCompare.ts   (from scripts/)
import fs from 'node:fs';
import path from 'node:path';
import { deriveRenderableClip, computePhaseMetrics, type FrameLandmarks, type LateralityConfig, type ContractMetrics } from 'pipeline';
import { loadSkill } from 'skill-registry';

const OUT_DIR = path.join(import.meta.dirname, 'output', 'ondevice-parity');
const CLIPS = [
  'free-throw-right', 'free-throw-right2', 'free-throw-right3',
  'free-throw-woman-left', 'free-throw-woman-left2', 'free-throw-woman-left3',
  'free-throw-woman-right', 'free-throw-woman-top-right',
];

// Task 7 (#11 R6/content/skills.json migration): loaded once via
// skill-registry instead of a direct content/skills.json read. Threaded all
// the way through metricsFor below - not just for laterality - since a real
// skill's frameSignals[].name (e.g. "wristY") differs from the pre-skill
// default's (e.g. "wristYImage"); passing it only to computePhaseMetrics
// while deriveRenderableClip still used the default would silently look up
// the wrong key.
const skill = loadSkill('basketball-free-throw');
const laterality: LateralityConfig = skill.laterality as LateralityConfig;

function load(file: string): FrameLandmarks[] {
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  return Array.isArray(raw) ? raw : raw.results;
}

function metricsFor(frames: FrameLandmarks[]) {
  const r = deriveRenderableClip(frames, laterality, skill);
  return { metrics: computePhaseMetrics(r.features, r.phases, r.fps, skill), side: r.side, confident: r.lateralityConfident };
}

function maxWorldDiff(a: FrameLandmarks[], b: FrameLandmarks[]): number {
  let max = 0;
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    if (!a[i].detected || !b[i].detected || !a[i].world || !b[i].world) continue;
    for (let j = 0; j < a[i].world!.length; j++) {
      const pa = a[i].world![j], pb = b[i].world![j];
      const d = Math.sqrt((pa[0] - pb[0]) ** 2 + (pa[1] - pb[1]) ** 2 + (pa[2] - pb[2]) ** 2);
      if (d > max) max = d;
    }
  }
  return max;
}

console.log('Pure-Swift-harness iOS vs RN-bridged iOS - same code, same device (iPhone 15 Simulator), two invocation paths\n');
let anyBridgeDivergence = false;
for (const clip of CLIPS) {
  const swiftFrames = load(path.join(OUT_DIR, 'iphone15', `${clip}.ios.landmarks.json`));
  const rnFrames = load(path.join(OUT_DIR, 'rn', `${clip}.rn.landmarks.json`));
  const pyFrames = load(path.join(OUT_DIR, `${clip}.python.landmarks.json`));

  const swift = metricsFor(swiftFrames);
  const rn = metricsFor(rnFrames);
  const py = metricsFor(pyFrames);

  const maxDiff = maxWorldDiff(swiftFrames, rnFrames);
  const sideAgree = swift.side === rn.side;
  if (!sideAgree || maxDiff > 0) anyBridgeDivergence = true;

  console.log(`${clip}:`);
  console.log(`  swift-vs-rn: side swift=${swift.side} rn=${rn.side} ${sideAgree ? 'AGREE' : '*** DISAGREE ***'}  max world-landmark diff=${maxDiff.toFixed(6)}m`);
  for (const name of Object.keys(swift.metrics) as Array<keyof ContractMetrics>) {
    const s = swift.metrics[name].value, r = rn.metrics[name].value, p = py.metrics[name].value;
    console.log(`    ${name.padEnd(24)} python=${p.toFixed(2).padStart(8)}  swift=${s.toFixed(2).padStart(8)}  rn=${r.toFixed(2).padStart(8)}  |swift-rn|=${Math.abs(s - r).toFixed(4)}`);
  }
}
console.log(`\nAny divergence introduced by the RN bridge itself: ${anyBridgeDivergence}`);

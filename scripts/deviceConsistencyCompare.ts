// Cross-device consistency check for the iOS MediaPipe harness - addresses
// the "each iPhone may be different" concern that originally motivated
// looking at cloud deployment at all (see /ondevice-parity-findings.md).
// Compares two runs of the SAME Swift harness / same MediaPipeTasksVision
// pod version / same CPU delegate, on two different simulated chip
// generations (iPhone 15 / A16 vs iPhone SE 3rd gen / A15), over the same 8
// real clips. Reads scripts/output/ondevice-parity/iphone15/ and
// .../iphoneSE/ (populate by copying each device's *.ios.landmarks.json
// output there after a harness run - see docs/ondevice-parity/README.md).
//
// Run: npx tsx deviceConsistencyCompare.ts   (from scripts/)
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
// skill-registry - see rnBridgeCompare.ts's identical comment for why it's
// threaded through deriveRenderableClip too, not just computePhaseMetrics.
const skill = loadSkill('basketball-free-throw');
const laterality: LateralityConfig = skill.laterality as LateralityConfig;

function load(dir: string, clip: string): FrameLandmarks[] {
  const raw = JSON.parse(fs.readFileSync(path.join(OUT_DIR, dir, `${clip}.ios.landmarks.json`), 'utf8'));
  return Array.isArray(raw) ? raw : raw.results;
}

function metricsFor(frames: FrameLandmarks[]): { metrics: ContractMetrics; side: string; confident: boolean } {
  const r = deriveRenderableClip(frames, laterality, skill);
  return { metrics: computePhaseMetrics(r.features, r.phases, r.fps, skill), side: r.side, confident: r.lateralityConfident };
}

console.log('iPhone 15 (A16) vs iPhone SE 3rd gen (A15) - same SDK/pod version, different chip\n');
let anyLateralityDisagreement = false;
for (const clip of CLIPS) {
  const f15 = load('iphone15', clip);
  const fSE = load('iphoneSE', clip);
  const m15 = metricsFor(f15);
  const mSE = metricsFor(fSE);
  const sideAgree = m15.side === mSE.side;
  if (!sideAgree) anyLateralityDisagreement = true;
  console.log(`${clip}: side 15=${m15.side}(${m15.confident}) SE=${mSE.side}(${mSE.confident}) ${sideAgree ? 'AGREE' : '*** DISAGREE ***'}`);
  for (const name of Object.keys(m15.metrics) as Array<keyof ContractMetrics>) {
    const a = m15.metrics[name].value, b = mSE.metrics[name].value;
    const diff = Math.abs(a - b);
    console.log(`   ${name.padEnd(24)} 15=${a.toFixed(2).padStart(8)}  SE=${b.toFixed(2).padStart(8)}  |diff|=${diff.toFixed(3)}`);
  }
}
console.log(`\nAny laterality disagreement between the two devices: ${anyLateralityDisagreement}`);

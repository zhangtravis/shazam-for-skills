// The comparison half of the on-device (iOS) vs server (Python) MediaPipe
// parity experiment (see ondeviceParityTest.ts for the Python side and
// /ondevice-parity-findings.md at the repo root for the write-up). Reads
// each clip's already-saved Python landmarks (scripts/output/ondevice-parity/
// <label>.python.landmarks.json) and the matching iOS-harness output
// (<label>.ios.landmarks.json - see docs/ondevice-parity/swift-harness/),
// runs the SAME unmodified pipeline math on both, and reports:
//
//   1. Raw per-joint landmark divergence (world-space, matched frame-by-
//      frame) - decoupled from phase detection, the most direct read on
//      "do the two instruments measure the same thing." This is the
//      comparison the task's Step 3 doesn't explicitly ask for but that
//      good experimental design needs: if phases differ between the two
//      landmark sets, a metric-level diff alone can't tell you whether that's
//      because the RAW POSE differs or because PHASE DETECTION latched onto
//      a different frame from similar poses - this isolates the former.
//   2. Full contract-metric comparison (Step 3), each landmark set run
//      through its own independent canonicalize -> laterality -> features ->
//      phases -> metrics pipeline - i.e. exactly what production actually
//      does with whichever extractor produced a given clip's landmarks.
//   3. The Step 4 decision rule: divergence vs. the live reference_bands
//      width per metric, ~20% flagged as the threshold per the task spec.
//
// Run: npx tsx ondeviceParityCompare.ts   (from scripts/). Clips whose
// *.ios.landmarks.json doesn't exist yet are reported as PENDING, not
// silently skipped - this script is meant to be run once as soon as ANY
// iOS output exists, not only once all 5 do.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { deriveRenderableClip, computePhaseMetrics, type FrameLandmarks, type LateralityConfig, type ContractMetrics, type SkillDefinition, type ToleranceProfile } from 'pipeline';
import { loadSkill } from 'skill-registry';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const OUT_DIR = path.join(HERE, 'output', 'ondevice-parity');

const CLIP_LABELS = [
  'free-throw-right', 'free-throw-right2', 'free-throw-right3',
  'free-throw-woman-left', 'free-throw-woman-left2', 'free-throw-woman-left3',
  'free-throw-woman-right', 'free-throw-woman-top-right',
];

// Key joints for the raw-landmark divergence check - the six landmark pairs
// docs/PIPELINE.md section 3 names as what this skill actually uses, so the
// comparison focuses on what the pipeline reads rather than all 33 points.
const KEY_LANDMARKS: Record<string, number> = {
  leftShoulder: 11, rightShoulder: 12, leftElbow: 13, rightElbow: 14,
  leftWrist: 15, rightWrist: 16, leftHip: 23, rightHip: 24,
  leftKnee: 25, rightKnee: 26, leftAnkle: 27, rightAnkle: 28,
};

/** Accepts either shape: a bare FrameLandmarks[] (what
 * ondeviceParityTest.ts saves for the Python side - it already unwraps
 * extractClipLandmarks's own `.frames`) or the full extract_poses.py-shaped
 * `{width,height,fps,frameCount,results}` object (what the Swift harness
 * writes, matching extract_poses.py's own top-level shape by design - see
 * ExtractionOutput.swift). Normalizing here rather than making the two
 * producers agree on a shape neither format is "more correct" than the
 * other for its own purpose. */
function loadFrames(file: string): FrameLandmarks[] | null {
  if (!fs.existsSync(file)) return null;
  const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (Array.isArray(parsed)) return parsed;
  if (parsed && Array.isArray(parsed.results)) return parsed.results;
  throw new Error(`${file}: unrecognized landmarks JSON shape (neither an array nor {results: [...]})`);
}

function euclidean3(a: number[], b: number[]): number {
  return Math.sqrt(a.reduce((sum, v, i) => sum + (v - b[i]) ** 2, 0));
}

function compareLandmarks(pyFrames: FrameLandmarks[], iosFrames: FrameLandmarks[]): void {
  const n = Math.min(pyFrames.length, iosFrames.length);
  if (pyFrames.length !== iosFrames.length) {
    console.log(`  ! frame count differs: python=${pyFrames.length} ios=${iosFrames.length} - comparing first ${n} by frameIdx`);
  }
  const perJointWorldDiffs: Record<string, number[]> = {};
  for (const name of Object.keys(KEY_LANDMARKS)) perJointWorldDiffs[name] = [];

  let bothDetected = 0;
  for (let i = 0; i < n; i++) {
    const py = pyFrames[i];
    const ios = iosFrames[i];
    if (!py.detected || !ios.detected || !py.world || !ios.world) continue;
    bothDetected++;
    for (const [name, idx] of Object.entries(KEY_LANDMARKS)) {
      perJointWorldDiffs[name].push(euclidean3(py.world[idx], ios.world[idx]));
    }
  }
  console.log(`  both-detected frames: ${bothDetected}/${n}`);
  console.log(`  world-space landmark divergence (meters), mean / max across both-detected frames:`);
  for (const [name, diffs] of Object.entries(perJointWorldDiffs)) {
    if (diffs.length === 0) { console.log(`    ${name.padEnd(14)} no matched frames`); continue; }
    const mean = diffs.reduce((a, b) => a + b, 0) / diffs.length;
    const max = Math.max(...diffs);
    console.log(`    ${name.padEnd(14)} mean=${mean.toFixed(4)}  max=${max.toFixed(4)}`);
  }
}

interface RenderableMetrics { metrics: ContractMetrics; side: string; confident: boolean; marginDescription: string }

function metricsFor(frames: FrameLandmarks[], laterality: LateralityConfig, skill: SkillDefinition): RenderableMetrics {
  const renderable = deriveRenderableClip(frames, laterality, skill);
  const metrics = computePhaseMetrics(renderable.features, renderable.phases, renderable.fps, skill);
  const marginDescription = renderable.lateralityMargin.basis === 'both_limbs'
    ? `${(renderable.lateralityMargin.marginRatio * 100).toFixed(2)}%`
    : renderable.lateralityMargin.basis;
  return { metrics, side: renderable.side, confident: renderable.lateralityConfident, marginDescription };
}

interface Row { clip: string; metric: string; phase: string; pythonValue: number; iosValue: number; absDiff: number; bandWidth: number | null; pctOfBand: number | null; verdict: string; }

function main() {
  // Task 7 (#11 R6/content/skills.json migration): loaded once via
  // skill-registry, threaded through both metricsFor calls below (not just
  // laterality) - see rnBridgeCompare.ts's identical comment for why.
  const skill = loadSkill('basketball-free-throw');
  const laterality: LateralityConfig = skill.laterality as LateralityConfig;

  const bandPath = path.join(OUT_DIR, 'reference_band.json');
  const band: ToleranceProfile | null = fs.existsSync(bandPath) ? JSON.parse(fs.readFileSync(bandPath, 'utf8')) : null;
  if (!band) console.log('WARNING: no reference_band.json found - run ondeviceParityTest.ts first. Band-width comparison will be skipped.\n');

  const rows: Row[] = [];
  let anyIosDataFound = false;

  for (const label of CLIP_LABELS) {
    console.log(`\n=== ${label} ===`);
    const pyFile = path.join(OUT_DIR, `${label}.python.landmarks.json`);
    const iosFile = path.join(OUT_DIR, `${label}.ios.landmarks.json`);
    const pyFrames = loadFrames(pyFile);
    const iosFrames = loadFrames(iosFile);

    if (!pyFrames) {
      console.log(`  PENDING: no Python landmarks at ${pyFile} - run ondeviceParityTest.ts first.`);
      continue;
    }
    if (!iosFrames) {
      console.log(`  PENDING: no iOS landmarks yet at ${iosFile} - run the Swift harness (docs/ondevice-parity/swift-harness/) and drop its output here.`);
      continue;
    }
    anyIosDataFound = true;

    compareLandmarks(pyFrames, iosFrames);

    const py = metricsFor(pyFrames, laterality, skill);
    const ios = metricsFor(iosFrames, laterality, skill);

    // Both platforms run through the SAME production laterality-confidence
    // gate a real caller would apply (checkLateralityConfidence for a live
    // attempt, excludedForAmbiguousLaterality for a reference band) - see
    // ondevice-parity-findings.md and laterality.ts's CONFIDENCE_MARGIN_RATIO.
    // A per-metric diff is only a meaningful "does the pose measurement
    // agree" question when BOTH sides are confident; comparing metrics from
    // an abstained pick just measures how differently two implementations
    // hallucinate a decision neither trusts, which is not the same finding.
    const abstainNote = !py.confident || !ios.confident
      ? ` (laterality NOT CONFIDENT - python: ${py.side} ${py.marginDescription}, confident=${py.confident}; ios: ${ios.side} ${ios.marginDescription}, confident=${ios.confident} - a real caller would reject/exclude this clip, not compare its metrics)`
      : '';
    console.log(`  laterality: python=${py.side} (${py.marginDescription}, confident=${py.confident})  ios=${ios.side} (${ios.marginDescription}, confident=${ios.confident})`);
    console.log(`  contract metrics (python vs ios)${abstainNote}:`);
    for (const name of Object.keys(py.metrics) as Array<keyof ContractMetrics>) {
      const pyMetric = py.metrics[name];
      const iosMetric = ios.metrics[name];
      const absDiff = Math.abs(pyMetric.value - iosMetric.value);
      const bandRange = band?.[name]?.range;
      const bandWidth = bandRange ? bandRange[1] - bandRange[0] : null;
      const pctOfBand = bandWidth ? (absDiff / bandWidth) * 100 : null;
      const bothConfident = py.confident && ios.confident;
      const verdict = !bothConfident
        ? 'ABSTAIN (laterality ambiguous on one or both platforms - not a real divergence)'
        : pctOfBand === null ? 'n/a (no band)' : pctOfBand < 20 ? 'PARITY HOLDS' : 'FLAGGED - large divergence';
      console.log(`    ${name.padEnd(24)} python=${pyMetric.value.toFixed(2).padStart(8)}  ios=${iosMetric.value.toFixed(2).padStart(8)}  |diff|=${absDiff.toFixed(2).padStart(6)}  bandWidth=${bandWidth?.toFixed(2) ?? 'n/a'}  ${pctOfBand !== null ? pctOfBand.toFixed(0) + '% of band' : ''}  ${verdict}`);
      rows.push({ clip: label, metric: name, phase: pyMetric.phase, pythonValue: pyMetric.value, iosValue: iosMetric.value, absDiff, bandWidth, pctOfBand, verdict });
    }
  }

  if (!anyIosDataFound) {
    console.log(`\nNo iOS landmark files found in ${OUT_DIR} yet - nothing to compare. This is expected until the Swift harness has actually been run on a device/Simulator (see docs/ondevice-parity/README.md). Re-run this script once at least one *.ios.landmarks.json exists.`);
    return;
  }

  fs.writeFileSync(path.join(OUT_DIR, 'comparison-rows.json'), JSON.stringify(rows, null, 2));

  const flagged = rows.filter((r) => r.verdict.startsWith('FLAGGED'));
  console.log(`\n${'='.repeat(70)}\nOVERALL: ${rows.length} metric comparisons across clips with iOS data.`);
  console.log(`${flagged.length} flagged as large divergence (>20% of band width).`);
  if (flagged.length === 0) {
    console.log('VERDICT: parity holds across every measured metric - on-device via the official SDK looks feasible on this evidence.');
  } else {
    console.log('VERDICT: parity does NOT hold broadly - flagged metrics:');
    for (const r of flagged) console.log(`  ${r.clip} / ${r.metric}: |diff|=${r.absDiff.toFixed(2)} (${r.pctOfBand?.toFixed(0)}% of band width ${r.bandWidth?.toFixed(2)})`);
  }
}

main();

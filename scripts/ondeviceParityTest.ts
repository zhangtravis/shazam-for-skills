// Python-side half of the on-device (iOS) vs server (Python) MediaPipe
// parity experiment. Runs the SAME extraction path production uses
// (extractClipLandmarks -> extractor/extract_poses.py, unmodified) and the
// SAME pipeline math (deriveRenderableClip -> computePhaseMetrics,
// unmodified) against a fixed set of real clips, and saves each clip's raw
// landmarks + computed metrics to output/ondevice-parity/ so the iOS-side
// numbers (once a Swift harness produces them, see docs/ondevice-parity/
// SwiftHarness/) can be diffed against this file without re-running Python.
//
// Run: npx tsx ondeviceParityTest.ts   (from scripts/, needs SUPABASE_URL/
// SUPABASE_SECRET_KEY in scripts/.env and the Python extractor installed)
import dotenv from 'dotenv';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { deriveRenderableClip, computePhaseMetrics, type LateralityConfig } from 'pipeline';
import { loadSkill } from 'skill-registry';
import { SupabaseStore } from 'supabase-client';
import { probeVideo } from './probeVideo';
import { extractClipLandmarks } from './pythonExtraction';

const HERE = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.join(HERE, '.env') });

const OUT_DIR = path.join(HERE, 'output', 'ondevice-parity');

// 5 real clips. Originally intended as 3 reference clips + 2 real attempt
// uploads for source diversity - checked the DB for `attempt`-role clips
// whose video is still in Storage (ADR 0014 deletes it on completion, so
// most are already gone) and found exactly 2 candidates, but both turned
// out to be BYTE-IDENTICAL (md5) to free-throw-right.mp4 and
// free-throw-woman-top-right.mp4 respectively - re-uploads of existing
// reference clips through the live-run path (see SESSION-NOTES 2026-08-05),
// not independent footage. No genuinely distinct attempt-role video
// currently exists in this project to test against. Documented in the
// findings doc rather than silently padding the set with duplicates -
// using 5 distinct reference-role clips instead, chosen for angle/subject
// diversity (3 side-view, 1 different side-view subject, 1 top-down - the
// hardest angle in the set).
const CLIPS: Array<{ label: string; path: string; role: 'reference' | 'attempt' }> = [
  { label: 'free-throw-right', path: path.join(HERE, 'downloads', 'free-throw-right.mp4'), role: 'reference' },
  { label: 'free-throw-right2', path: path.join(HERE, 'downloads', 'free-throw-right2.mp4'), role: 'reference' },
  { label: 'free-throw-right3', path: path.join(HERE, 'downloads', 'free-throw-right3.mp4'), role: 'reference' },
  { label: 'free-throw-woman-right', path: path.join(HERE, 'downloads', 'free-throw-woman-right.mp4'), role: 'reference' },
  { label: 'free-throw-woman-top-right', path: path.join(HERE, 'downloads', 'free-throw-woman-top-right.mp4'), role: 'reference' },
];

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  // Task 7 (#11 R6/content/skills.json migration): loaded once via
  // skill-registry, threaded through deriveRenderableClip/computePhaseMetrics
  // below too - see rnBridgeCompare.ts's identical comment for why.
  const skill = loadSkill('basketball-free-throw');
  const laterality: LateralityConfig = skill.laterality as LateralityConfig;

  const store = new SupabaseStore('service');
  const band = await store.getReferenceBand('basketball-free-throw');
  fs.writeFileSync(path.join(OUT_DIR, 'reference_band.json'), JSON.stringify(band?.metrics ?? null, null, 2));
  console.log(`reference_bands: nClips=${Object.values(band?.metrics ?? {})[0]?.nClips ?? 'n/a'} (current live band - thin, see findings doc)\n`);

  const results: Record<string, unknown> = {};

  for (const clip of CLIPS) {
    if (!fs.existsSync(clip.path)) {
      console.log(`SKIP ${clip.label}: no file at ${clip.path}`);
      continue;
    }
    console.log(`\n=== ${clip.label} (${clip.role}) ===`);
    const probe = await probeVideo(clip.path);
    const t0 = Date.now();
    const { frames } = await extractClipLandmarks(clip.path, { fps: probe.fps });
    const detected = frames.filter((f) => f.detected).length;
    console.log(`  python: ${detected}/${frames.length} detected, ${probe.width}x${probe.height} @ ${probe.fps.toFixed(2)}fps, ${((Date.now() - t0) / 1000).toFixed(1)}s`);

    fs.writeFileSync(path.join(OUT_DIR, `${clip.label}.python.landmarks.json`), JSON.stringify(frames));

    const renderable = deriveRenderableClip(frames, laterality, skill);
    console.log(`  side=${renderable.side} confident=${renderable.lateralityConfident} phases=${JSON.stringify(renderable.phases)}`);
    console.log(`  metrics:`, Object.fromEntries(Object.entries(renderable.features[renderable.phases.release]! as object)));

    const metrics = computePhaseMetrics(renderable.features, renderable.phases, renderable.fps, skill);
    console.log(`  contract metrics:`);
    for (const [name, m] of Object.entries(metrics)) {
      console.log(`    ${name.padEnd(24)} phase=${m.phase.padEnd(15)} value=${m.value.toFixed(2)}`);
    }

    results[clip.label] = {
      role: clip.role,
      width: probe.width,
      height: probe.height,
      fps: probe.fps,
      detectionRate: detected / frames.length,
      side: renderable.side,
      lateralityConfident: renderable.lateralityConfident,
      phases: renderable.phases,
      metrics,
    };
  }

  fs.writeFileSync(path.join(OUT_DIR, 'python-results.json'), JSON.stringify(results, null, 2));
  console.log(`\nWrote ${path.join(OUT_DIR, 'python-results.json')} and per-clip landmarks JSON.`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

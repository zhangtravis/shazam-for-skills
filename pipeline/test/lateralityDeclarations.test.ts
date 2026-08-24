import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ALL_SIGNALS, MIN_VALIDATION_MARGIN_RATIO, scoreSkillSignals, withMirrors } from '../src/lateralityValidation';
import { describeMargin } from '../src/laterality';
import type { FrameLandmarks, LateralitySignal, LimbSet, PositionLandmark, Side } from '../src/types';
import groundTruth from './fixtures/laterality-ground-truth.json';

/**
 * Guards GitHub issue #37: a per-skill `signal` declaration in
 * content/skills.json is currently just a string a human typed - nothing
 * checks it's the RIGHT string, and a wrong one produces confident, wrong
 * answers rather than an error (that's exactly what happened with
 * basketball's original `peak_height` declaration - see issue #9 and
 * docs/PIPELINE.md §4.2). This file is the check that makes a wrong
 * declaration fail loudly instead of shipping silently.
 *
 * Ground truth for each skill lives in
 * `fixtures/laterality-ground-truth.json` - real fixture filenames plus
 * their independently-established (rendered-and-eyeballed) known side,
 * doubled with `withMirrors` for free, unlabelled opposite-side coverage
 * (see `mirror.ts`). Adding a second skill's ground truth is a new entry
 * in that JSON file plus its own real-clip fixtures - nothing in THIS file
 * needs to change (see `import.meta.glob` below), matching issue #37's
 * acceptance criterion that a second skill needs no new TypeScript here.
 */

interface GroundTruthEntry {
  skillId: string;
  limbSet: LimbSet;
  landmark: PositionLandmark;
  clips: Array<{ fixture: string; side: Side }>;
}

interface LateralityDeclaration {
  model: string;
  limbSet: LimbSet;
  signal: LateralitySignal;
  landmark: PositionLandmark;
  validatedAgainstFixtures?: string[];
  worstMarginRatio?: number;
}

// Every real-clip fixture, keyed by filename - globbed rather than
// statically imported one-by-one so a new skill's fixtures need no new
// import line here, only new files matching this same pattern.
const fixtureModules = import.meta.glob('./fixtures/real-clip-*.json', { eager: true }) as Record<string, { default: unknown }>;

function loadFixture(filename: string): FrameLandmarks[] {
  const key = `./fixtures/${filename}`;
  const mod = fixtureModules[key];
  if (!mod) {
    throw new Error(`laterality-ground-truth.json references fixture "${filename}", but no file matches ./fixtures/${filename}`);
  }
  return mod.default as unknown as FrameLandmarks[];
}

const HERE = path.dirname(fileURLToPath(import.meta.url));
// Task 7 (#11 R6): content/skills.json (the old single-skill file) is
// deleted; this now points at content/skills/basketball-free-throw.json,
// the one real per-skill declaration file that replaced it (skill-registry,
// #11) - a ground-truth entry whose skillId has no match here is simply
// skipped below (there is nothing yet to validate it against), not a
// failure. Read with plain `fs`, not skill-registry's `loadSkill` -
// `pipeline/` stays pure (no fs/network/Node-only imports in `src/`), and
// that purity is the whole reason the registry workspace exists instead of
// pipeline importing it. Only the path changed; the file's `laterality`
// shape is unchanged (a plain data file, not run through validateSkill).
const skillsJsonPath = path.join(HERE, '..', '..', 'content', 'skills', 'basketball-free-throw.json');
const declaredSkill = JSON.parse(fs.readFileSync(skillsJsonPath, 'utf8')) as { id: string; laterality: LateralityDeclaration };

describe('per-skill laterality signal declarations (GitHub issue #37)', () => {
  for (const entry of groundTruth as GroundTruthEntry[]) {
    describe(entry.skillId, () => {
      const clips = withMirrors(
        entry.clips.map((c) => ({ label: c.fixture, frames: loadFixture(c.fixture), knownSide: c.side })),
      );
      const reports = scoreSkillSignals(clips, { limbSet: entry.limbSet, landmark: entry.landmark });

      it('scores every declared signal against known-handedness clips (real + mirrored)', () => {
        // The harness itself: assert nothing here beyond "it ran and
        // covered every signal" - this is the measurement, not the guard.
        // Failures below are what actually blocks a bad declaration.
        expect(Object.keys(reports).sort()).toEqual([...ALL_SIGNALS].sort());
        for (const signal of ALL_SIGNALS) {
          expect(reports[signal].totalCount).toBe(clips.length);
        }
      });

      if (entry.skillId === 'basketball-free-throw') {
        it('reproduces the documented peak_height (4/8) vs excursion (8/8) result', () => {
          // Locks in the exact numbers issue #37 was filed with, so this
          // guard is proven to actually discriminate a bad declaration
          // (peak_height) from a good one (excursion), not just pass
          // trivially. If pose extraction or the signal math ever
          // regresses, this is the first thing that should fail.
          expect(reports.peak_height.correctCount).toBe(4);
          expect(reports.excursion.correctCount).toBe(8);
        });
      }

      if (declaredSkill.id === entry.skillId) {
        it('the declared signal is fully validated: correct on every cited clip, above the noise floor', () => {
          const declared = declaredSkill.laterality;
          const report = reports[declared.signal];
          if (report.misses.length > 0) {
            const detail = report.misses.map((m) => `${m.clipLabel}: expected ${m.expectedSide}, got ${m.gotSide} (${describeMargin(m.margin)})`).join('; ');
            expect.fail(`declared signal "${declared.signal}" is wrong on ${report.misses.length}/${report.totalCount} ground-truth clips: ${detail}`);
          }
          expect(report.worstMarginRatio).toBeGreaterThanOrEqual(MIN_VALIDATION_MARGIN_RATIO);
        });

        it('the declaration cites the fixtures actually used and an accurate worst margin', () => {
          // Catches a stale or fabricated evidence field - the declaration
          // has to actually match what the harness measures, not just be
          // present (see issue #37's item 3, "declarations must cite
          // evidence").
          const declared = declaredSkill.laterality;
          expect(declared.validatedAgainstFixtures, 'laterality.validatedAgainstFixtures must be set').toBeDefined();
          expect(new Set(declared.validatedAgainstFixtures)).toEqual(new Set(entry.clips.map((c) => c.fixture)));
          expect(declared.worstMarginRatio, 'laterality.worstMarginRatio must be set').toBeDefined();
          expect(declared.worstMarginRatio!).toBeCloseTo(reports[declared.signal].worstMarginRatio, 3);
        });
      }
    });
  }

  it('every ground-truth clip mirrors to the opposite side (mirror.ts sanity check, not signal-specific)', () => {
    // If mirroring were ever broken (e.g. a landmark pair miswired), this
    // is the direct check - independent of which signal is declared.
    // "return 'right' fails" from issue #37's acceptance criteria: a
    // constant-answer signal would fail every mirrored clip here.
    for (const entry of groundTruth as GroundTruthEntry[]) {
      for (const clip of entry.clips) {
        const mirrored = withMirrors([{ label: clip.fixture, frames: loadFixture(clip.fixture), knownSide: clip.side }]);
        expect(mirrored[1].knownSide).toBe(clip.side === 'right' ? 'left' : 'right');
      }
    }
  });
});

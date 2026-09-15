import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { extractFeatureSeries } from '../src/features';
import { detectPhases } from '../src/keyEvents';
import { computePhaseMetrics } from '../src/metrics';
import { resolveLaterality } from '../src/laterality';
import { BASKETBALL_LATERALITY_CONFIG } from './fixtures';
import type { SkillDefinition } from '../src/skill';

const HERE = path.dirname(new URL(import.meta.url).pathname);
const dir = path.join(HERE, 'fixtures');
const golden = JSON.parse(fs.readFileSync(path.join(dir, 'golden-basketball.json'), 'utf8'));

// Loaded via fs, same as strategies.test.ts and skill.test.ts - pipeline/src/
// itself never reads the filesystem (CLAUDE.md), but pipeline/test/ may.
const skill = JSON.parse(fs.readFileSync(
  path.join(HERE, '..', '..', 'content', 'skills', 'basketball-free-throw.json'),
  'utf8',
)) as SkillDefinition;

// The regression oracle for basketball read as data. Every number here was
// first produced by the pre-refactor pipeline on real clips, and any drift was
// a bug in the refactor. Regenerated ONCE since, deliberately, 2026-09-15:
// setup and dip moved to shot.ts (shot_setup / shot_dip) after rendering them
// against the video showed the old chain placing both mid-dribble on four of
// these nine clips - see shot.ts. release, followThrough and every metric read
// at them are unchanged. Any other drift is still a bug, not a reason to
// regenerate this file. Driving all three entrypoints
// from the real skill file (rather than their pre-Task-5 legacy defaults) is
// the actual proof this task exists to produce: byte-identical output when
// basketball is read as data, not hardcoded.
describe('basketball output is byte-identical through the refactor', () => {
  for (const name of Object.keys(golden)) {
    it(`${name} produces identical phases and metrics`, () => {
      // Every real-clip-*.json fixture is a bare array of frames (no wrapping
      // object, no `fps` field) - confirmed across all 9 before this was written.
      const frames = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'));
      const side = resolveLaterality(frames, BASKETBALL_LATERALITY_CONFIG).side;
      const features = extractFeatureSeries(frames, side, skill);
      const phases = detectPhases(features, 30, skill);
      const metrics = computePhaseMetrics(features, phases, 30, skill);
      expect({ side, phases, metrics }).toEqual(golden[name]);
    });
  }
});

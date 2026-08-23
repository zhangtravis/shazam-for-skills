import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { extractFeatureSeries } from '../src/features';
import { detectPhases } from '../src/keyEvents';
import { computePhaseMetrics } from '../src/metrics';
import { resolveLaterality } from '../src/laterality';
import { BASKETBALL_LATERALITY_CONFIG } from './fixtures';

const HERE = path.dirname(new URL(import.meta.url).pathname);
const dir = path.join(HERE, 'fixtures');
const golden = JSON.parse(fs.readFileSync(path.join(dir, 'golden-basketball.json'), 'utf8'));

// The regression oracle for the whole registry refactor. Every number here was
// produced by the pre-refactor pipeline on real clips. Any drift is a bug in the
// refactor, not a reason to regenerate this file.
describe('basketball output is byte-identical through the refactor', () => {
  for (const name of Object.keys(golden)) {
    it(`${name} produces identical phases and metrics`, () => {
      // Every real-clip-*.json fixture is a bare array of frames (no wrapping
      // object, no `fps` field) - confirmed across all 9 before this was written.
      const frames = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'));
      const side = resolveLaterality(frames, BASKETBALL_LATERALITY_CONFIG).side;
      const features = extractFeatureSeries(frames, side);
      const phases = detectPhases(features, 30);
      const metrics = computePhaseMetrics(features, phases, 30);
      expect({ side, phases, metrics }).toEqual(golden[name]);
    });
  }
});

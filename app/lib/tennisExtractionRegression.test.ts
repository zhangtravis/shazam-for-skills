import { beforeEach, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { URL } from 'node:url';
import { analyzeAttempt, type FrameLandmarks, type LateralityConfig, type SkillDefinition } from 'pipeline';
import type { ReferenceBand } from './api';

vi.mock('../modules/pose-extractor/src/PoseExtractorModule', () => ({
  default: { extract: vi.fn(), extractMulti: vi.fn(), probeFps: vi.fn(), bundledModelPath: vi.fn(), addListener: vi.fn() },
}));
import PoseExtractor from '../modules/pose-extractor/src/PoseExtractorModule';
import { extractOnDevice, analyzeExtraction } from './onDeviceExtraction';

const fixture = JSON.parse(readFileSync(new URL('../../pipeline/test/fixtures/extraction-tennis-forehand-1021.json', import.meta.url), 'utf8')) as {
  single: FrameLandmarks[]; multiple: FrameLandmarks[];
};
const skill = JSON.parse(readFileSync(new URL('../../pipeline/test/fixtures/tennis-forehand-production-v1.json', import.meta.url), 'utf8')) as SkillDefinition;
// Validity runs before band comparison. Broad ranges isolate the rejection,
// rather than making this test depend on changing production calibration.
const band = {
  id: 'validity-only', skill: skill.id,
  metrics: Object.fromEntries(skill.metrics.map((metric) => [metric.name, {
    phase: metric.phase, mean: 0, range: [-10000, 10000], nClips: 10, confidence: 'ok',
  }])),
} as ReferenceBand;
const laterality = skill.laterality as LateralityConfig;

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(PoseExtractor.bundledModelPath).mockReturnValue('/model.task');
  vi.mocked(PoseExtractor.probeFps).mockResolvedValue(30);
  vi.mocked(PoseExtractor.addListener).mockReturnValue({ remove: vi.fn() });
  vi.mocked(PoseExtractor.extract).mockResolvedValue(JSON.stringify({ results: fixture.single }));
  vi.mocked(PoseExtractor.extractMulti).mockResolvedValue(JSON.stringify({ results: fixture.multiple }));
});

it('reproduces the real rejection caused by three-person extraction on IMG_1021', () => {
  expect(analyzeAttempt(fixture.single, band.metrics, laterality, skill).valid).toBe(true);
  expect(analyzeAttempt(fixture.multiple, band.metrics, laterality, skill)).toMatchObject({
    valid: false, validity: { failure: 'incomplete_motion' },
  });
});

it('the phone extraction and analysis path accepts the previously working forehand', async () => {
  const frames = await extractOnDevice('file:///IMG_1021.MOV');
  expect(analyzeExtraction(frames, band, laterality, skill).valid).toBe(true);
  expect(PoseExtractor.extract).toHaveBeenCalledWith('file:///IMG_1021.MOV', '/model.task', 30, 'cpu');
  expect(PoseExtractor.extractMulti).not.toHaveBeenCalled();
});

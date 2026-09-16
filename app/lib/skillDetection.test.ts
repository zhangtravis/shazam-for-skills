import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { FrameLandmarks } from 'pipeline';
import { AUTO_SKILL, decideSkill } from './skillDetection';
import { classifyClip, listSkills } from './api';
import PoseExtractor from '../modules/pose-extractor/src/PoseExtractorModule';

vi.mock('./api', () => ({ classifyClip: vi.fn(), listSkills: vi.fn() }));
vi.mock('../modules/pose-extractor/src/PoseExtractorModule', () => ({ default: { extractStills: vi.fn() } }));
vi.mock('expo-file-system', () => ({ File: class { base64Sync() { return 'ZnJhbWU='; } } }));

const frames = Array.from({ length: 60 }, (_, i) => ({
  frameIdx: i, timestampMs: Math.round((i / 30) * 1000), detected: true, image: [], world: [],
})) as unknown as FrameLandmarks[];

describe('decideSkill', () => {
  beforeEach(() => {
    vi.mocked(classifyClip).mockReset();
    vi.mocked(listSkills).mockReset().mockResolvedValue(['basketball-free-throw', 'golf-iron-swing']);
    vi.mocked(PoseExtractor.extractStills).mockReset().mockResolvedValue(['file:///a.jpg', 'file:///b.jpg']);
  });

  it("returns the athlete's own choice untouched, without asking anything", async () => {
    await expect(decideSkill('file:///clip.mov', frames, 'golf-iron-swing')).resolves.toEqual({ skill: 'golf-iron-swing' });
    expect(classifyClip).not.toHaveBeenCalled();
    expect(PoseExtractor.extractStills).not.toHaveBeenCalled();
  });

  it('classifies frames of the clip when the picker is on auto-detect', async () => {
    vi.mocked(classifyClip).mockResolvedValue({ skill: 'golf-iron-swing', choices: [], movement: 'golf-iron-swing', confidence: 'high' });
    await expect(decideSkill('file:///clip.mov', frames, AUTO_SKILL)).resolves.toEqual({ skill: 'golf-iron-swing' });
    expect(classifyClip).toHaveBeenCalledWith(['ZnJhbWU=', 'ZnJhbWU=']);
    // Stills are grabbed at real frame timestamps, the same rule the phase
    // stills use - never at frameIndex/fps (see pipeline's stillSeekMs).
    const [, timestamps] = vi.mocked(PoseExtractor.extractStills).mock.calls[0]!;
    expect(timestamps.length).toBeGreaterThan(1);
    expect(timestamps).toEqual([...timestamps].sort((a, b) => a - b));
  });

  // Tennis: the classifier reads the sport reliably and the stroke not at
  // all (coach/src/classify.ts), so it returns the two strokes to ask about.
  it('passes the choices through when the server could not decide', async () => {
    vi.mocked(classifyClip).mockResolvedValue({ skill: null, choices: ['tennis-forehand', 'tennis-backhand-one-handed'], movement: 'tennis', confidence: 'high' });
    await expect(decideSkill('file:///clip.mov', frames, AUTO_SKILL)).resolves.toEqual({ choices: ['tennis-forehand', 'tennis-backhand-one-handed'] });
  });

  // The rule this file exists for: never guess. Offline, a model timeout and
  // a clip with nobody in it all end in a question, not a default skill.
  it('asks rather than guessing when classification fails', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.mocked(classifyClip).mockRejectedValue(new Error('offline'));
    await expect(decideSkill('file:///clip.mov', frames, AUTO_SKILL)).resolves.toEqual({ choices: ['basketball-free-throw', 'golf-iron-swing'] });
    warn.mockRestore();
  });

  it('asks when no frame has a person in it, without calling the model', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const empty = frames.map((f) => ({ ...f, detected: false, image: null })) as unknown as FrameLandmarks[];
    await expect(decideSkill('file:///clip.mov', empty, AUTO_SKILL)).resolves.toEqual({ choices: ['basketball-free-throw', 'golf-iron-swing'] });
    expect(classifyClip).not.toHaveBeenCalled();
    warn.mockRestore();
  });
});

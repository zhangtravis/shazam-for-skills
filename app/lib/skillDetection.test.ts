import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AUTO_SKILL, classificationSeekMs, decideSkill } from './skillDetection';
import { classifyClip, listSkills } from './api';
import PoseExtractor from '../modules/pose-extractor/src/PoseExtractorModule';

vi.mock('./api', () => ({ classifyClip: vi.fn(), listSkills: vi.fn() }));
vi.mock('../modules/pose-extractor/src/PoseExtractorModule', () => ({ default: { extractStills: vi.fn() } }));
vi.mock('expo-file-system', () => ({ File: class { base64Sync() { return 'ZnJhbWU='; } } }));

const DURATION_MS = 10_000;

describe('classificationSeekMs', () => {
  it('classificationSeekMs spreads four frames across the clip', () => {
    expect(classificationSeekMs(10_000)).toEqual([2_000, 4_000, 6_000, 8_000]);
    // Whole milliseconds: the native frame grabber takes them as given.
    expect(classificationSeekMs(4_999)).toEqual([1_000, 2_000, 2_999, 3_999]);
  });

  it('has nothing to offer for a clip with no usable duration', () => {
    expect(classificationSeekMs(0)).toEqual([]);
    expect(classificationSeekMs(-1)).toEqual([]);
    expect(classificationSeekMs(Number.NaN)).toEqual([]);
  });
});

describe('decideSkill', () => {
  beforeEach(() => {
    vi.mocked(classifyClip).mockReset();
    vi.mocked(listSkills).mockReset().mockResolvedValue(['basketball-free-throw', 'golf-iron-swing']);
    vi.mocked(PoseExtractor.extractStills).mockReset().mockResolvedValue(['file:///a.jpg', 'file:///b.jpg']);
  });

  it("returns the athlete's own choice untouched, without asking anything", async () => {
    await expect(decideSkill('file:///clip.mov', DURATION_MS, 'golf-iron-swing')).resolves.toEqual({ skill: 'golf-iron-swing' });
    expect(classifyClip).not.toHaveBeenCalled();
    expect(PoseExtractor.extractStills).not.toHaveBeenCalled();
  });

  it('classifies frames of the clip when the picker is on auto-detect', async () => {
    vi.mocked(classifyClip).mockResolvedValue({ skill: 'golf-iron-swing', choices: [], movement: 'golf-iron-swing', confidence: 'high' });
    await expect(decideSkill('file:///clip.mov', DURATION_MS, AUTO_SKILL)).resolves.toEqual({ skill: 'golf-iron-swing' });
    expect(classifyClip).toHaveBeenCalledWith(['ZnJhbWU=', 'ZnJhbWU=']);
    // Frames come from the clip's own duration: nothing on the phone has
    // landmarks any more (tracking runs on the server, after this decision).
    expect(PoseExtractor.extractStills).toHaveBeenCalledWith('file:///clip.mov', [2_000, 4_000, 6_000, 8_000]);
  });

  // Tennis: the classifier reads the sport reliably and the stroke not at
  // all (coach/src/classify.ts), so it returns the two strokes to ask about.
  it('passes the choices through when the server could not decide', async () => {
    vi.mocked(classifyClip).mockResolvedValue({ skill: null, choices: ['tennis-forehand', 'tennis-backhand-one-handed'], movement: 'tennis', confidence: 'high' });
    await expect(decideSkill('file:///clip.mov', DURATION_MS, AUTO_SKILL)).resolves.toEqual({ choices: ['tennis-forehand', 'tennis-backhand-one-handed'] });
  });

  // The rule this file exists for: never guess. Offline, a model timeout and
  // a clip with nobody in it all end in a question, not a default skill.
  it('asks rather than guessing when classification fails', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.mocked(classifyClip).mockRejectedValue(new Error('offline'));
    await expect(decideSkill('file:///clip.mov', DURATION_MS, AUTO_SKILL)).resolves.toEqual({ choices: ['basketball-free-throw', 'golf-iron-swing'] });
    warn.mockRestore();
  });

  it('asks when the clip has no usable duration, without grabbing frames or calling the model', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await expect(decideSkill('file:///clip.mov', Number.NaN, AUTO_SKILL)).resolves.toEqual({ choices: ['basketball-free-throw', 'golf-iron-swing'] });
    expect(PoseExtractor.extractStills).not.toHaveBeenCalled();
    expect(classifyClip).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(/duration/));
    warn.mockRestore();
  });
});

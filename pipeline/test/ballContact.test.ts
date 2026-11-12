import { afterEach, describe, expect, it, vi } from 'vitest';
import { resolveStrategy, STRATEGIES, type StrategyArgs } from '../src/strategies';
import type { ObjectObservation, ObjectTracks } from '../src/tracks';
import { readFileSync } from 'node:fs';
import { analyzeReferenceClip } from '../src/analyzeReferenceClip';
import { deriveRenderableClip } from '../src/renderable';
import { analyzeAttempt } from '../src/analyzeAttempt';
import { buildToleranceProfile } from '../src/diff';
import type { SkillDefinition } from '../src/skill';
import type { FrameLandmarks, LateralityConfig } from '../src/types';

const observation = (center: [number, number], confidence = 0.5): ObjectObservation => ({
  center, confidence, box: [0.4, 0.4, 0.1, 0.1],
});
function run(objects?: ObjectTracks, params = {}) {
  const args = {
    features: Array(12).fill(null), idxs: Array.from({ length: 12 }, (_, i) => i),
    signalMap: new Map(), signalOf: () => 0, fps: 30,
    resolved: { backswingTop: 2 }, objects,
    params: { ball: 'ball', implement: 'racket', minConfidence: 0.5,
      searchFrom: 'backswingTop', fallback: 'stroke_contact_v2', ...params },
  } as StrategyArgs;
  return resolveStrategy('ball_contact')(args);
}
function tracks(frame: number, confidence = 0.5, center: [number, number] = [0.45, 0.45]): ObjectTracks {
  const ball = Array(12).fill(null);
  const racket = Array(12).fill(null);
  ball[frame] = observation(center, confidence);
  racket[frame] = observation([0.45, 0.45]);
  return { ball, racket };
}
afterEach(() => vi.restoreAllMocks());
describe('ball_contact', () => {
  function fallback() {
    vi.spyOn(STRATEGIES, 'stroke_contact_v2').mockReturnValue(5);
    vi.spyOn(STRATEGIES, 'stroke_finish_v2').mockReturnValue(8);
  }
  it('picks the first frame the ball enters the expanded racket box', () => {
    fallback();
    const objects = tracks(4, 0.5, [0.38, 0.45]);
    objects.ball[6] = observation([0.45, 0.45]); objects.racket[6] = observation([0.45, 0.45]);
    expect(run(objects)).toBe(4);
  });
  it('falls back for absent tracks, absent implement, and a ball outside the box', () => {
    fallback();
    expect(run()).toBe(5);
    expect(run({ ball: tracks(4).ball })).toBe(5);
    expect(run(tracks(4, 1, [0.9, 0.9]))).toBe(5);
  });
  it('ball_contact falls back when the ball is not seen near the racket', () => {
    fallback();
    // The ball is seen far from the racket early in the swing (frame 3 is where
    // it is merely nearest) and is null on every frame around contact.
    // Contact must be stroke_contact_v2's frame, never the nearest-ball frame.
    const ball = Array(12).fill(null);
    const racket = Array(12).fill(null);
    ball[3] = observation([0.8, 0.8]); racket[3] = observation([0.45, 0.45]);
    racket[5] = observation([0.45, 0.45]);
    ball[10] = observation([0.7, 0.7]); racket[10] = observation([0.45, 0.45]);
    const result = run({ ball, racket });
    expect(result).toBe(5);
    expect(result).not.toBe(3);
  });
  it('expands the racket box by exactly 25% of its diagonal', () => {
    fallback();
    // Box x spans 0.4-0.5; diagonal ~0.1414, so 25% = ~0.0354 and the expanded
    // edge is ~0.5354. x=0.55 is inside a 50% expansion (~0.5707) but not 25%.
    expect(run(tracks(4, 0.5, [0.55, 0.45]))).toBe(5);
    expect(run(tracks(4, 0.5, [0.53, 0.45]))).toBe(4);
  });
  it('throws a named error when an object track is misaligned with the features', () => {
    fallback();
    const short = tracks(4);
    short.ball.pop();
    expect(() => run(short)).toThrow(/ball_contact: object track "ball" has 11 entries/);
    const long = tracks(4);
    long.racket.push(null);
    expect(() => run(long)).toThrow(/ball_contact: object track "racket" has 13 entries/);
  });
  it.todo('forehand contact matches the eye-checked frame on real clips - needs GPU tracks and person-checked frames (R5)');
  it.todo('a back-view forehand gets a contact frame from the ball - needs GPU tracks (R5)');
  it('ignores low confidence for either object', () => {
    fallback();
    expect(run(tracks(4, 0.49))).toBe(5);
    const objects = tracks(4); objects.racket[4]!.confidence = 0.49;
    expect(run(objects)).toBe(5);
  });
  it('excludes the backswing anchor and observations at or after the swing finish', () => {
    fallback(); expect(run(tracks(2))).toBe(5); expect(run(tracks(9))).toBe(5);
    expect(run(tracks(8))).toBe(5);
  });
  it('rejects recursive fallback and invalid configuration', () => {
    fallback(); expect(() => run(undefined, { fallback: 'ball_contact' })).toThrow(/fallback/);
    expect(() => run(undefined, { minConfidence: 2 })).toThrow(/minConfidence/);
    expect(() => run(undefined, { searchFrom: 'missing' })).toThrow(/searchFrom/);
  });
});

// These are real BODY fixtures with synthetic object observations. They prove
// plumbing and compatibility, never object-tracker accuracy on a real clip.
const load = (path: string) => JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8'));
describe('object option plumbing on real body fixtures', () => {
  it.each([
    ['tennis-forehand', 'real-clip-tennis-forehand-nadal'],
    ['tennis-forehand', 'real-clip-tennis-forehand-backview'],
    ['tennis-backhand-one-handed', 'real-clip-tennis-backhand-federer-a'],
  ])('preserves the exact legacy fallback for %s / %s', (id, clip) => {
    const skill = load(`../../content/skills/${id}.json`) as SkillDefinition;
    const legacy = structuredClone(skill);
    legacy.phases.find(p => p.name === 'contact')!.strategy = 'stroke_contact_v2';
    const data = load(`./fixtures/${clip}.json`);
    const frames = (data.frames ?? data.results) as FrameLandmarks[];
    const laterality = skill.laterality as LateralityConfig;
    const expected = analyzeReferenceClip(frames, laterality, legacy).phases;
    expect(analyzeReferenceClip(frames, laterality, skill).phases).toEqual(expected);
    expect(analyzeReferenceClip(frames, laterality, skill, { objects: {} }).phases).toEqual(expected);
  });
  it('passes synthetic objects through reference, renderable and attempt entry points', () => {
    const skill = load('../../content/skills/tennis-forehand.json') as SkillDefinition;
    const frames = load('./fixtures/real-clip-tennis-forehand-nadal.json').frames as FrameLandmarks[];
    const laterality = skill.laterality as LateralityConfig;
    const baseline = analyzeReferenceClip(frames, laterality, skill);
    const target = baseline.phases.contact + 1;
    const ball = Array(frames.length).fill(null), racket = Array(frames.length).fill(null);
    ball[target] = observation([0.45, 0.45]); racket[target] = observation([0.45, 0.45]);
    const options = { objects: { ball, racket } };
    expect(analyzeReferenceClip(frames, laterality, skill, options).phases.contact).toBe(target);
    expect(deriveRenderableClip(frames, laterality, skill, options).phases.contact).toBe(target);
    const tolerances = Object.fromEntries(skill.metrics.map(m => [m.name, m.tolerance]));
    const profile = buildToleranceProfile([baseline.metrics], tolerances as never);
    const attempt = analyzeAttempt(frames, profile, laterality, skill, options);
    expect(attempt.valid).toBe(true);
    if (attempt.valid) expect(attempt.phases.contact).toBe(target);
  });
  it('retains a valid attempt and legacy phases when the only overlap is at finish', () => {
    const skill = load('../../content/skills/tennis-forehand.json') as SkillDefinition;
    const frames = load('./fixtures/real-clip-tennis-forehand-nadal.json').frames as FrameLandmarks[];
    const laterality = skill.laterality as LateralityConfig;
    const baseline = analyzeReferenceClip(frames, laterality, skill);
    const ball = Array(frames.length).fill(null), racket = Array(frames.length).fill(null);
    ball[baseline.phases.finish] = observation([0.45, 0.45]);
    racket[baseline.phases.finish] = observation([0.45, 0.45]);
    const options = { objects: { ball, racket } };
    const tolerances = Object.fromEntries(skill.metrics.map(m => [m.name, m.tolerance]));
    const profile = buildToleranceProfile([baseline.metrics], tolerances as never);
    expect(analyzeAttempt(frames, profile, laterality, skill).valid).toBe(true);
    const attempt = analyzeAttempt(frames, profile, laterality, skill, options);
    expect(attempt.valid).toBe(true);
    if (attempt.valid) expect(attempt.phases).toEqual(baseline.phases);
    expect(analyzeReferenceClip(frames, laterality, skill, options).phases).toEqual(baseline.phases);
    expect(deriveRenderableClip(frames, laterality, skill, options).phases).toEqual(baseline.phases);
  });

});

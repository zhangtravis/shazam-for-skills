import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { analyzeReferenceClip } from '../src/analyzeReferenceClip';
import { analyzeAttempt } from '../src/analyzeAttempt';
import { buildToleranceProfile } from '../src/diff';
import type { FrameLandmarks, LateralityConfig } from '../src/types';
import type { SkillDefinition } from '../src/skill';

/**
 * A band that flags a professional's stroke is not a comparison, it is noise.
 *
 * Live on 2026-09-15 the forehand band came from three clips whose contact
 * elbow angles all sat high (138-165) with an 8-degree tolerance, so it read
 * [137, 164] - and 18 of 27 professional forehands measured from real
 * footage fell outside it, Nadal among them ("the arm stopping short at
 * contact", said the coaching, about Nadal). The cause was two-fold: too few
 * reference clips to show the real spread (measured across 27 pro forehands:
 * mean 127, SD 19, 10th-90th percentile 101-151), and a tolerance authored
 * before that spread was measured.
 *
 * This is the leave-one-out version of that question, over real reference
 * clips: build the band from every clip but one, then score the held-out clip
 * against it, exactly as a user's attempt is scored. A pro must come out
 * inside the band. It fails if someone narrows a tolerance, or trims the
 * reference set back to a handful of similar clips.
 */
const read = (path: string) => JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8'));
const framesOf = (file: unknown) => ((file as { frames?: FrameLandmarks[]; results?: FrameLandmarks[] }).frames
  ?? (file as { results: FrameLandmarks[] }).results);

const SKILLS: Array<{ id: string; clips: string[] }> = [
  {
    id: 'tennis-forehand',
    clips: [
      './fixtures/real-clip-tennis-forehand-nadal.json',
      './fixtures/real-clip-tennis-forehand-nadal-front-2010.json',
      './fixtures/real-clip-tennis-forehand-dimitrov-slowmo.json',
      './fixtures/real-clip-tennis-forehand-ref-a8749840ad.json',
      './fixtures/real-clip-tennis-forehand-ref-7894e06f13.json',
      './fixtures/real-clip-tennis-forehand-ref-930a917375.json',
      './fixtures/real-clip-tennis-forehand-ref-0a52c4f9e0.json',
    ],
  },
  {
    id: 'tennis-backhand-one-handed',
    clips: [
      './fixtures/real-clip-tennis-backhand-federer-b.json',
      './fixtures/real-clip-tennis-backhand-wawrinka-rally.json',
      './fixtures/real-clip-tennis-backhand-ref-8828e3f617.json',
      './fixtures/real-clip-tennis-backhand-ref-d628d20934.json',
    ],
  },
];

describe('a tennis band does not flag the professionals it is built from', () => {
  for (const { id, clips } of SKILLS) {
    const skill = read(`../../content/skills/${id}.json`) as SkillDefinition;
    const laterality = skill.laterality as LateralityConfig;
    const tolerances = Object.fromEntries(skill.metrics.map((m) => [m.name, m.tolerance]));
    const analysed = clips.map((path) => analyzeReferenceClip(framesOf(read(path)), laterality, skill));

    for (const [held, path] of clips.entries()) {
      it(`${id}: ${path.split('/').pop()} scores in band against the others`, () => {
        const band = buildToleranceProfile(analysed.filter((_, i) => i !== held).map((a) => a.metrics), tolerances as never);
        const result = analyzeAttempt(framesOf(read(path)), band, laterality, skill);
        // Two of these clips open at the top of the backswing and are
        // deliberately rejected as attempts (see the skill tests); they still
        // contribute to the band, so only score the ones a user could submit.
        if (!result.valid) return;
        const flagged = Object.entries(result.diffs)
          .filter(([, diff]) => !diff.inBand)
          .map(([name, diff]) => `${name} ${diff.userValue.toFixed(1)} outside [${diff.referenceRange.map((v) => v.toFixed(1)).join(', ')}]`);
        expect(flagged).toEqual([]);
      });
    }
  }
});

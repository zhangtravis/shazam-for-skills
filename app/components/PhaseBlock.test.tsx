// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PhaseFeedback, SkillContent } from '../lib/api';
import PhaseBlock from './PhaseBlock';
import * as referenceRing from '../lib/referenceRing';
import golf from '../../content/skills/golf-iron-swing.json';

vi.mock('expo-image', () => ({ Image: ({ source, accessibilityLabel, onLoad, onError }: any) => <img src={source.uri} alt={accessibilityLabel} onError={onError} onLoad={() => onLoad({ source: { width: 1280, height: 720 } })} /> }));
// PhaseBlock pulls in `skillLabel` from `./SkillPicker`, which does a real
// (value, not type-only) import of `../lib/api` for `listSkills` - without
// this mock that module's own `expo-constants` import drags in
// expo-modules-core, which throws on the undefined `__DEV__` global under
// jsdom. comparison.test.tsx hits the same transitive chain and mocks the
// same way.
vi.mock('../lib/api', () => ({ listSkills: vi.fn().mockResolvedValue([]), getReferenceFrames: vi.fn().mockResolvedValue(null), getAttemptFrames: vi.fn().mockResolvedValue(null) }));
afterEach(cleanup);

const content = { ...golf, definition: golf } as unknown as SkillContent;
const diffs = [{ name: 'earlyExtension', diff: { phase: 'impact', userValue: 0.19, referenceMean: 0.04, referenceRange: [0.0, 0.08] as [number, number], deltaFromMean: 0.15, inBand: false } }];

function renderPhase(feedback: PhaseFeedback | undefined, over: Partial<React.ComponentProps<typeof PhaseBlock>> = {}) {
  return render(
    <PhaseBlock
      phase="impact" skillContent={content} diffs={diffs} feedback={feedback}
      youUri="/you.jpg" coachUri="/reference.jpg" referenceLandmarks={null}
      side="right" referenceSide="right" size="featured" wide={false} {...over}
    />,
  );
}

describe('PhaseBlock', () => {
  it('renders the verdict, then the headline and all three beats once "Why?" is pressed', () => {
    renderPhase({ severity: 'major', headline: 'Hips thrusting toward the ball',
      observation: 'Your hips moved 0.19 torso-lengths.', whyItMatters: 'The spine has to stand up.',
      correction: 'Keep your rear pockets back.', priorityJoint: 'hip' });
    // react-native-web's `textTransform: 'uppercase'` is applied via CSS
    // class, which jsdom does not compute into `textContent` - the DOM text
    // node under jsdom stays the untransformed label. See severityStyle.ts.
    expect(screen.getByText('Needs work')).toBeTruthy();
    expect(screen.getByText('Circled: your right hip')).toBeTruthy();
    // The headline and the beats are collapsed by default (Fix round 1, Task
    // 7 review: the still pair + cue is the trimmed breakdown view) - the
    // one-line cue above is the phase's first read.
    expect(screen.queryByText('Hips thrusting toward the ball')).toBeNull();
    expect(screen.queryByText(/torso-lengths/)).toBeNull();
    // phaseCue derives its text from this same correction sentence when the
    // coach wrote no separate `cue`, so it's on screen once already, before
    // "Why?" duplicates it as the "WHAT TO FEEL" beat - asserting the exact
    // count (not just >0) is what makes this test actually distinguish "the
    // cue" from "the cue plus the beat".
    expect(screen.getAllByText(/rear pockets/)).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Why?' }));
    expect(screen.getByText('Hips thrusting toward the ball')).toBeTruthy();
    expect(screen.getByText(/torso-lengths/)).toBeTruthy();
    expect(screen.getByText(/stand up/)).toBeTruthy();
    expect(screen.getAllByText(/rear pockets/)).toHaveLength(2);
  });

  it('renders a clean phase without empty mechanism or correction sections once "Why?" is pressed', () => {
    renderPhase({ severity: 'good', headline: 'Consistent here',
      observation: 'Everything landed inside the reference range.', whyItMatters: null,
      correction: null, priorityJoint: null });
    fireEvent.click(screen.getByRole('button', { name: 'Why?' }));
    expect(screen.getByText('On reference')).toBeTruthy();
    expect(screen.queryByText('WHY IT MATTERS')).toBeNull();
    expect(screen.queryByText('WHAT TO FEEL')).toBeNull();
    expect(screen.queryByText(/^Circled:/)).toBeNull();
  });

  it('renders the keep/next beats on a clean phase once "Why?" is pressed', () => {
    renderPhase({ severity: 'good', headline: 'Consistent here',
      observation: 'Everything landed inside the reference range.', whyItMatters: null, correction: null,
      keepDoing: 'Your base is the strongest part of this swing.',
      workOnNext: 'Lead wrist is inside the range but at the loose end.', priorityJoint: null });
    // phaseCue falls back to workOnNext (no correction on a clean phase), so
    // it's on screen once already, before "Why?" duplicates it as the "WORK
    // ON NEXT" beat - see the flagged-phase test's comment on the same
    // pattern, and why the exact count matters here.
    expect(screen.getAllByText(/loose end/)).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Why?' }));
    expect(screen.getByText('KEEP DOING')).toBeTruthy();
    expect(screen.getByText(/strongest part/)).toBeTruthy();
    expect(screen.getByText('WORK ON NEXT')).toBeTruthy();
    expect(screen.getAllByText(/loose end/)).toHaveLength(2);
  });

  it('renders no keep/next labels on a row written before those fields existed', () => {
    // Absent, not null - an empty labelled section reads as a load failure.
    renderPhase({ severity: 'good', headline: 'Consistent here',
      observation: 'Everything landed inside the reference range.', whyItMatters: null,
      correction: null, priorityJoint: null });
    fireEvent.click(screen.getByRole('button', { name: 'Why?' }));
    expect(screen.queryByText('KEEP DOING')).toBeNull();
    expect(screen.queryByText('WORK ON NEXT')).toBeNull();
  });

  it('shows no keep/next beats beside a real flaw', () => {
    renderPhase({ severity: 'major', headline: 'Hips thrusting toward the ball',
      observation: 'Your hips moved 0.19 torso-lengths.', whyItMatters: 'The spine has to stand up.',
      correction: 'Keep your rear pockets back.', keepDoing: null, workOnNext: null, priorityJoint: 'hip' });
    fireEvent.click(screen.getByRole('button', { name: 'Why?' }));
    expect(screen.queryByText('KEEP DOING')).toBeNull();
    expect(screen.queryByText('WORK ON NEXT')).toBeNull();
  });

  it('renders a pre-2026-09-10 row through the legacy feedback branch once "Why?" is pressed', () => {
    // An absent `observation` is the discriminator - see PhaseFeedback.feedback.
    renderPhase({ feedback: 'Elbow flares out at release.', priorityJoint: 'elbow' } as unknown as PhaseFeedback);
    fireEvent.click(screen.getByRole('button', { name: 'Why?' }));
    expect(screen.getByText('Elbow flares out at release.')).toBeTruthy();
  });

  it('shows the pending stand-in while coaching has not landed', () => {
    renderPhase(undefined, { diffs: undefined });
    expect(screen.getByText('Comparing to reference…')).toBeTruthy();
  });

  it('draws a ring on the reference still when a joint is flagged', () => {
    renderPhase(
      { severity: 'major', headline: 'h', observation: 'o', whyItMatters: 'w', correction: 'c', priorityJoint: 'hip' },
      { referenceLandmarks: Array.from({ length: 33 }, () => [0.5, 0.5] as [number, number]) },
    );
    fireEvent.load(screen.getByAltText('COACH phase frame'));
    expect(screen.queryByTestId('reference-ring')).not.toBeNull();
  });

  it('draws no ring when the phase has no flagged joint', () => {
    renderPhase(
      { severity: 'good', headline: 'h', observation: 'o', whyItMatters: null, correction: null, priorityJoint: null },
      { referenceLandmarks: Array.from({ length: 33 }, () => [0.5, 0.5] as [number, number]) },
    );
    expect(screen.queryByTestId('reference-ring')).toBeNull();
  });

  // Regression for the Task 11 fix round 1 defect: `side` (the athlete's own
  // clip, synchronous) and `referenceSide` (the reference clip, async, and
  // legitimately null on a fetch failure or before it resolves) were once
  // collapsed into one prop. That made the caption fall back to the sideless
  // "Circled: your hip" whenever the reference fetch hadn't resolved yet -
  // permanently, on an outright failure - even though the athlete's own side
  // was in hand synchronously the whole time. This must keep passing even
  // when referenceLandmarks/referenceSide are null, since that is exactly
  // the "reference fetch failed" case.
  it('keeps the athlete-side caption even when the reference fetch has not resolved', () => {
    renderPhase(
      { severity: 'major', headline: 'h', observation: 'o', whyItMatters: 'w', correction: 'c', priorityJoint: 'hip' },
      { side: 'right', referenceSide: null, referenceLandmarks: null },
    );
    expect(screen.getByText('Circled: your right hip')).toBeTruthy();
  });
});

 it('projects the reference using its own loaded aspect and hides the ring on load failure', () => {
    const project = vi.spyOn(referenceRing, 'referenceRingPosition');
    renderPhase(
      { severity: 'major', headline: 'h', observation: 'o', whyItMatters: 'w', correction: 'c', priorityJoint: 'hip' },
      { referenceLandmarks: Array.from({ length: 33 }, () => [0.5, 0.7] as [number, number]) },
    );
    expect(screen.queryByTestId('reference-ring')).toBeNull();
    fireEvent.load(screen.getByAltText('COACH phase frame'));
    expect(project.mock.calls.at(-1)?.[4]).toBe(1280 / 720);
    fireEvent.error(screen.getByAltText('COACH phase frame'));
    expect(screen.queryByTestId('reference-ring')).toBeNull();
    project.mockRestore();
 });

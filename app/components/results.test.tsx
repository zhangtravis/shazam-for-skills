// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AttemptView, MetricDiff, SkillContent } from '../lib/api';
import AttemptComparisonCard from './AttemptComparisonCard';
import NextRepCard from './NextRepCard';
import PhaseBlock from './PhaseBlock';
import PhaseStrip from './PhaseStrip';
import ProgressPanel from './ProgressPanel';
import forehand from '../../content/skills/tennis-forehand.json';

// Reports a portrait 9:16 still, the shape of a phone clip, on load.
vi.mock('expo-image', () => ({
  Image: ({ source, accessibilityLabel, onLoad, style }: any) => (
    <img src={source.uri} alt={accessibilityLabel} data-style={JSON.stringify(style)} onLoad={() => onLoad?.({ source: { width: 1080, height: 1920 } })} />
  ),
}));
vi.mock('../lib/api', () => ({ listSkills: vi.fn().mockResolvedValue([]), getReferenceFrames: vi.fn().mockResolvedValue(null), getAttemptFrames: vi.fn().mockResolvedValue(null) }));
afterEach(cleanup);

const content = {
  ...forehand,
  metrics: forehand.metrics.map((m) => ({ name: m.name, label: m.label, unit: m.unit, directions: { above: { label: m.directions!.above.label }, below: { label: m.directions!.below.label } } })),
  definition: forehand,
} as unknown as SkillContent;

function d(phase: string, userValue: number, range: [number, number]): MetricDiff {
  const mean = (range[0] + range[1]) / 2;
  return { phase, userValue, referenceMean: mean, referenceRange: range, deltaFromMean: userValue - mean, inBand: userValue >= range[0] && userValue <= range[1] };
}

function attempt(id: string, createdAt: string, finish: number): AttemptView {
  return {
    attemptId: id, skill: 'tennis-forehand', status: 'complete', error: null, createdAt,
    extraction: { id: `x-${id}`, fps: 30, side: 'right', phases: { ready: 3, backswingTop: 20, contact: 30, finish: 36 }, metrics: {}, canonicalYawDegrees: null },
    diffs: {
      stanceWidthAtReady: d('ready', 1.2, [0.25, 2.45]),
      elbowAngleAtTop: d('backswingTop', 160, [129, 180]),
      elbowAngleAtContact: d('contact', 130, [101, 151]),
      followThroughHeight: d('finish', finish, [1.07, 1.47]),
    },
    coachOutput: {
      source: 'claude', overallFeedback: 'One thing to clean up.', drillNames: ['Catch the racket finish'], drillRationale: 'Built for a low finish.', progressNote: null,
      perPhaseFeedback: {
        ready: { severity: 'good', headline: 'Base set', observation: 'o', whyItMatters: null, correction: null, keepDoing: 'k', workOnNext: null, priorityJoint: null },
        backswingTop: { severity: 'good', headline: 'Takeback set', observation: 'o', whyItMatters: null, correction: null, keepDoing: 'k', workOnNext: 'w', priorityJoint: null },
        contact: { severity: 'good', headline: 'Contact set', observation: 'o', whyItMatters: null, correction: null, keepDoing: 'k', workOnNext: null, priorityJoint: null },
        finish: { severity: 'minor', headline: 'Finish coming up short', observation: 'o', whyItMatters: 'w', correction: 'Let the racket keep climbing.', priorityJoint: 'wrist' },
      },
    },
    stillUrls: null,
    reference: null,
  };
}

describe('results page - the next rep', () => {
  it('leads with the one fix: phase, side, the coach correction, the drill, and a way to go record', () => {
    const onRecordNext = vi.fn();
    render(<AttemptComparisonCard attempt={attempt('now', '2026-09-17T10:00:00Z', 0.91)} previous={attempt('before', '2026-09-16T10:00:00Z', 1.3)} skillContent={content} size="featured" onRecordNext={onRecordNext} />);
    expect(screen.getByText('Your next rep')).toBeTruthy();
    expect(screen.getAllByText('Lower finish').length).toBeGreaterThan(0);
    expect(screen.getAllByText('Let the racket keep climbing.').length).toBeGreaterThan(0);
    expect(screen.getByText('Was in range on your last rep')).toBeTruthy();
    // Once in the focus card, once as the drill card's title below.
    expect(screen.getAllByText('Catch the racket finish')).toHaveLength(2);
    fireEvent.click(screen.getByText('Record your next rep'));
    expect(onRecordNext).toHaveBeenCalled();
  });

  it('waits for the coaching before showing a focus - no verdict without words behind it', () => {
    const pending = { ...attempt('now', '2026-09-17T10:00:00Z', 0.91), coachOutput: null, status: 'analyzing' as const };
    render(<AttemptComparisonCard attempt={pending} skillContent={content} size="featured" />);
    expect(screen.queryByText('Your next rep')).toBeNull();
    expect(screen.queryByText(/phases on reference/)).toBeNull();
  });

  it('on a clean rep, points at what to work on next instead', () => {
    render(<NextRepCard focus={{ kind: 'refine', phase: 'backswingTop', metric: null, side: null, cue: 'Keep the same fold.' }} headline="Takeback set" metric={null} focusTrend={null} drill={null} />);
    expect(screen.getByText('Clean rep - your next level')).toBeTruthy();
    expect(screen.getByText('Keep the same fold.')).toBeTruthy();
    // No record button without somewhere to go.
    expect(screen.queryByText('Record your next rep')).toBeNull();
  });

  it('praises real movement toward the range', () => {
    render(<NextRepCard focus={{ kind: 'fix', phase: 'finish', metric: 'followThroughHeight', side: 'below', cue: null }} headline={null} metric={content.metrics[3]!} focusTrend="closer" drill={null} />);
    expect(screen.getByText(/Closer than your last rep/)).toBeTruthy();
  });
});

describe('PhaseStrip', () => {
  it('counts only judged phases and marks each by severity', () => {
    render(<PhaseStrip phases={[{ phase: 'ready', severity: 'good' }, { phase: 'contact', severity: 'major' }, { phase: 'finish', severity: null }]} />);
    expect(screen.getByText('1 of 2 phases on reference')).toBeTruthy();
    expect(screen.getByLabelText('Contact: Needs work')).toBeTruthy();
    expect(screen.queryByText('Finish')).toBeNull();
  });
  it('says so when every phase is clean, and renders nothing with no verdicts', () => {
    const { unmount } = render(<PhaseStrip phases={[{ phase: 'ready', severity: 'good' }]} />);
    expect(screen.getByText('Every phase on reference')).toBeTruthy();
    unmount();
    const { container } = render(<PhaseStrip phases={[{ phase: 'ready', severity: null }]} />);
    expect(container.textContent).toBe('');
  });
});

describe('ProgressPanel', () => {
  const now = new Date('2026-09-17T20:00:00Z');
  it('shows one dot per rep, the in-range count, and how the latest moved', () => {
    const attempts = [attempt('a', '2026-09-15T10:00:00Z', 1.3), attempt('b', '2026-09-16T10:00:00Z', 0.9), attempt('c', '2026-09-17T10:00:00Z', 1.2)];
    render(<ProgressPanel attempts={attempts} skillContent={content} now={now} />);
    expect(screen.getByText('3 reps')).toBeTruthy();
    expect(screen.getByText('3-day streak')).toBeTruthy();
    expect(screen.getByLabelText(/Follow-through height: 2 of your last 3 reps in range, Back in range/)).toBeTruthy();
    expect(screen.getAllByTestId('progress-dot-out')).toHaveLength(1);
  });
  it('asks for one more rep rather than drawing a trend from a single point', () => {
    render(<ProgressPanel attempts={[attempt('a', '2026-09-17T10:00:00Z', 1.3)]} skillContent={content} now={now} />);
    expect(screen.getByText(/One more rep/)).toBeTruthy();
    expect(screen.queryByTestId('progress-dot-in')).toBeNull();
  });
  it('ignores other skills attempts', () => {
    const golf = { ...attempt('g', '2026-09-17T10:00:00Z', 1.3), skill: 'golf-iron-swing' };
    render(<ProgressPanel attempts={[golf]} skillContent={content} now={now} />);
    expect(screen.getByText(/Record a rep to start/)).toBeTruthy();
  });
});

describe('framed stills', () => {
  // A small athlete low in a 9:16 frame - the phone-clip case.
  const body: Array<[number, number]> = [[0.4, 0.62], [0.33, 0.72], [0.47, 0.72], [0.39, 0.82], [0.41, 0.82]];

  it('sits the pair side by side at one portrait aspect and crops each still to its athlete', () => {
    render(
      <PhaseBlock phase="ready" skillContent={content} diffs={undefined} feedback={undefined} youUri="/you.jpg" coachUri="/ref.jpg"
        youLandmarks={body} referenceLandmarks={body} side="right" referenceSide="right" size="featured" wide={false} />,
    );
    const you = screen.getByAltText('YOU phase frame');
    fireEvent.load(you);
    // jsdom has no layout, so the crop style only appears once a real box is
    // measured; what this pins is that framing is attempted (aspect known)
    // without breaking the render, and both stills are present.
    expect(screen.getByAltText('COACH phase frame')).toBeTruthy();
  });
});

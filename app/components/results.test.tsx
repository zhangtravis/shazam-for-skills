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
// AttemptComparisonCard now renders ReplayHero (Task 7), which imports
// expo-video and the on-device replay index (expo-file-system) - neither
// works under jsdom. Forcing `readReplay` to null keeps every card on the
// still-flipbook path, which is also the path that renders the cue text the
// word-budget test below counts (see ReplayHero's own doc comment).
vi.mock('expo-video', () => ({
  useVideoPlayer: () => ({ play: () => {}, pause: () => {}, currentTime: 0, playbackRate: 1, muted: false, timeUpdateEventInterval: 0, videoTrack: null, addListener: () => ({ remove: () => {} }) }),
  VideoView: () => null,
}));
vi.mock('../lib/replayStore', () => ({ readReplay: () => null }));
afterEach(cleanup);

function wordCount(text: string | null): number {
  return (text ?? '').trim().split(/\s+/).filter(Boolean).length;
}

/** Words actually read on the first screen, node by node (Fix round 1, Task
 * 7 review). `firstScreen.textContent` concatenates sibling `Text` elements
 * with no separator - react-native-web gives each its own `<div>`, so
 * "...before contact" next to "Was in range..." reads back as one glued
 * "contactWas", silently losing a word at every element boundary and making
 * the budget look roomier than it is. Counting each text node's own words
 * and summing avoids that (a node's *internal* spaces are real, only the
 * *boundaries between* nodes were the problem). Chip labels are navigation,
 * not first-screen prose, so any text node inside a `[data-testid=
 * "phase-chip"]` is skipped rather than counted and subtracted. */
function firstScreenWordCount(container: HTMLElement): number {
  const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      const inChip = (node.parentElement as HTMLElement | null)?.closest('[data-testid="phase-chip"], [data-testid="comparison-controls"], [data-testid="comparison-frames"]');
      return inChip ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT;
    },
  });
  let words = 0;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) words += wordCount(node.textContent);
  return words;
}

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

/** `attempt()` with an explicit, at-the-coach's-own-budget `cue` (8 words -
 * `PhaseFeedback.cue`'s own ceiling) on its focus phase (`finish`), and real
 * `stillUrls` rather than `attempt()`'s `null`, so the word-budget test below
 * exercises the true worst case: the longest cue the coach is ever allowed
 * to write, not a shorter example, and no "Not detected" filler (2 words)
 * from a still that only exists because this fixture doesn't provide one. */
function attemptWithCoaching(): AttemptView {
  const a = attempt('now', '2026-09-17T10:00:00Z', 0.91);
  return {
    ...a,
    coachOutput: {
      ...a.coachOutput!,
      perPhaseFeedback: {
        ...a.coachOutput!.perPhaseFeedback,
        finish: { ...a.coachOutput!.perPhaseFeedback.finish!, cue: 'Drive the elbow up high before the contact' },
      },
    },
    stillUrls: {
      ready: '/you-ready.jpg', backswingTop: '/you-backswing.jpg', contact: '/you-contact.jpg', finish: '/you-finish.jpg',
    } as unknown as AttemptView['stillUrls'],
  };
}

describe('results page - the next rep', () => {
  it('leads with the replay cue and the trend; the drill and verdict tags wait behind the breakdown', () => {
    const onRecordNext = vi.fn();
    render(<AttemptComparisonCard attempt={attempt('now', '2026-09-17T10:00:00Z', 0.91)} previous={attempt('before', '2026-09-16T10:00:00Z', 1.3)} skillContent={content} size="featured" onRecordNext={onRecordNext} />);
    // The focus phase's cue now lives once, in ReplayHero - phaseCue falls
    // back to the correction's first sentence when the coach wrote no
    // explicit `cue` (this attempt fixture doesn't), so it's the same words
    // the old NextRepCard used to quote, just not duplicated below it.
    expect(screen.getByText('Let the racket keep climbing.')).toBeTruthy();
    expect(screen.getByText('Was in range on your last rep')).toBeTruthy();
    // The eyebrow, side tag and drill line are gone from NextRepCard - see
    // its own doc comment for why (redundant with the button; over budget).
    expect(screen.queryByText('Your next rep')).toBeNull();
    expect(screen.queryByText('Lower finish')).toBeNull();
    expect(screen.queryByText('Catch the racket finish')).toBeNull();
    fireEvent.click(screen.getByText('Record your next rep'));
    expect(onRecordNext).toHaveBeenCalled();
    // The drill is still here - one tap away, no longer duplicated.
    fireEvent.click(screen.getByRole('button', { name: /explore breakdown/i }));
    expect(screen.getByText('Catch the racket finish')).toBeTruthy();
  });

  it('waits for the coaching before showing a focus - no verdict without words behind it', () => {
    const onRecordNext = vi.fn();
    const pending = { ...attempt('now', '2026-09-17T10:00:00Z', 0.91), coachOutput: null, status: 'analyzing' as const };
    render(<AttemptComparisonCard attempt={pending} skillContent={content} size="featured" onRecordNext={onRecordNext} />);
    // No `focus` yet, so `NextRepCard` doesn't render at all - no trend line
    // (there is nothing to compare) and no button, even though `onRecordNext`
    // was given somewhere to go, because there is no focus to attach it to.
    expect(screen.queryByText(/last rep/)).toBeNull();
    expect(screen.queryByText('Record your next rep')).toBeNull();
    // And the breakdown, once opened, has nothing to show either - PhaseStrip
    // renders no text with an empty verdict list (see its own test).
    fireEvent.click(screen.getByRole('button', { name: /explore breakdown/i }));
    expect(screen.queryByText(/phases on reference/)).toBeNull();
  });

  it('first screen keeps coaching prose within a 26-word budget', () => {
    // Worst case, not a comfortable example: an 8-word cue (the coach's own
    // ceiling) and a `previous` attempt that produces the longest trend line
    // in TREND_COPY ('slipped' - "Was in range on your last rep", 7 words).
    render(<AttemptComparisonCard attempt={attemptWithCoaching()} previous={attempt('before', '2026-09-16T10:00:00Z', 1.3)} skillContent={content} size="featured" onRecordNext={() => {}} />);
    const firstScreen = screen.getByTestId('first-screen');
    // Measured (not guessed) at 19 with this fixture - see NextRepCard's own
    // doc comment for the arithmetic this pins.
    expect(firstScreenWordCount(firstScreen)).toBeLessThanOrEqual(26);
  });

  it('the breakdown is collapsed by default and opens on tap', () => {
    render(<AttemptComparisonCard attempt={attemptWithCoaching()} skillContent={content} size="featured" />);
    expect(screen.queryByText('WHAT HAPPENED')).toBeNull();
    expect(screen.queryByText("Coach's take")).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /explore breakdown/i }));
    expect(screen.getByText("Coach's take")).toBeTruthy();
  });
});

describe('NextRepCard', () => {
  it('shows the trend line and hides the button when there is nowhere to record', () => {
    render(<NextRepCard focusTrend="closer" />);
    expect(screen.getByText(/Closer than your last rep/)).toBeTruthy();
    expect(screen.queryByText('Record your next rep')).toBeNull();
  });

  it('renders the record button, without a trend line, when given somewhere to go', () => {
    const onRecordNext = vi.fn();
    render(<NextRepCard focusTrend={null} onRecordNext={onRecordNext} />);
    expect(screen.queryByText(/last rep/)).toBeNull();
    fireEvent.click(screen.getByText('Record your next rep'));
    expect(onRecordNext).toHaveBeenCalled();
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

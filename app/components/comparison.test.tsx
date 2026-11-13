// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AttemptView, SkillContent } from '../lib/api';
import AttemptComparisonCard from './AttemptComparisonCard';
import AttemptSummaryRow from './AttemptSummaryRow';
import MetricRow from './MetricRow';
import ProcessingBar from './ProcessingBar';
import golf from '../../content/skills/golf-iron-swing.json';

vi.mock('expo-image', () => ({ Image: ({ source, accessibilityLabel, onError }: { source: { uri: string }; accessibilityLabel: string; onError: () => void }) => <img src={source.uri} alt={accessibilityLabel} onError={onError} /> }));
vi.mock('../lib/api', () => ({ listSkills: vi.fn().mockResolvedValue([]), getReferenceFrames: vi.fn().mockResolvedValue(null), getAttemptFrames: vi.fn().mockResolvedValue(null) }));
// AttemptComparisonCard now renders ReplayHero (Task 7), which imports
// expo-video and the on-device replay index (expo-file-system) - neither
// works under jsdom. Forcing `readReplay` to null keeps every card on the
// still-flipbook path. See results.test.tsx's identical mocks.
vi.mock('expo-video', () => ({
  useVideoPlayer: () => ({ play: () => {}, pause: () => {}, currentTime: 0, playbackRate: 1, muted: false, timeUpdateEventInterval: 0, videoTrack: null, addListener: () => ({ remove: () => {} }) }),
  VideoView: () => null,
}));
vi.mock('../lib/replayStore', () => ({ readReplay: () => null }));
afterEach(cleanup);

/** Task 7 moved the phase grid, "Coach's take", progress note and drills
 * behind "See full breakdown" (collapsed by default) - open it before
 * asserting on anything that used to be visible immediately. */
function openBreakdown() {
  fireEvent.click(screen.getByRole('button', { name: /explore breakdown/i }));
}

const content = { ...golf, definition: golf } as unknown as SkillContent;
const attempt: AttemptView = {
  attemptId: 'test-attempt', skill: golf.id, status: 'complete', error: null,
  createdAt: '2026-09-01T12:00:00Z',
  extraction: { id: 'test-extraction', fps: 30, side: 'right', phases: { top: 70, address: 25, impact: 102, finish: 143 }, metrics: {}, canonicalYawDegrees: null },
  diffs: { spineTilt: { phase: 'address', userValue: 32, referenceMean: 35, referenceRange: [31, 39], deltaFromMean: -3, inBand: true } },
  coachOutput: { source: 'claude', perPhaseFeedback: {}, overallFeedback: 'Keep your head centered.', drillNames: [], progressNote: 'Your posture is more consistent.' },
  stillUrls: { address: '/address.jpg', top: '/top.jpg' } as unknown as AttemptView['stillUrls'],
  reference: { stillUrls: { address: '/reference.jpg' } as unknown as AttemptView['stillUrls'] },
};

describe('attempt presentation', () => {
  it('opens the history row and uses the earliest real phase for its thumbnail', () => {
    const onPress = vi.fn();
    render(<AttemptSummaryRow attempt={attempt} onPress={onPress} />);
    expect(screen.getByAltText('You attempt thumbnail').getAttribute('src')).toBe('/address.jpg');
    fireEvent.click(screen.getByRole('button', { name: /Review Golf Iron Swing/ }));
    expect(onPress).toHaveBeenCalledOnce();
  });
  it('shows an explicit fallback if a thumbnail fails', () => {
    render(<AttemptSummaryRow attempt={attempt} onPress={vi.fn()} />);
    fireEvent.error(screen.getByAltText('You attempt thumbnail'));
    expect(screen.getByText('No frame')).toBeTruthy();
  });
  it('renders the declared golf phases, coaching and progress', () => {
    render(<AttemptComparisonCard attempt={attempt} skillContent={content} />);
    openBreakdown();
    // Each phase name now also labels a ReplayHero chip above the
    // breakdown (Task 7), so it appears twice - the chip and the phase
    // block's own header - hence getAllByText rather than getByText here.
    for (const phase of ['Address', 'Top', 'Impact', 'Finish']) expect(screen.getAllByText(phase).length).toBeGreaterThan(0);
    expect(screen.getByText('Keep your head centered.')).toBeTruthy();
    expect(screen.getByText('Your posture is more consistent.')).toBeTruthy();
    // The metric row is a further tap in (PhaseBlock's own "Why?"), behind
    // `address`'s block - it's the only phase with a diff on this fixture.

    // Degrees never render as a number - see MetricRow.tsx - just the verdict.
    expect(screen.queryByText(/°/)).toBeNull();
    expect(screen.getByText('In range')).toBeTruthy();
  });
  it('shows progressive comparisons without falsely saying the attempt finished', () => {
    render(<AttemptComparisonCard attempt={{ ...attempt, status: 'analyzing', diffs: null, coachOutput: null }} skillContent={content} size="featured" />);
    expect(screen.getByText('Your attempt is taking shape')).toBeTruthy();
    expect(screen.queryByText('Latest attempt')).toBeNull();
    // "Getting your coaching feedback…" is status, not coaching (Fix round 1,
    // Task 7 review) - it sits above "See full breakdown", so this must be
    // true before any tap, not after.
    expect(screen.getByText('Getting your coaching feedback…')).toBeTruthy();
    openBreakdown();
    expect(screen.getByText('Coaching is on its way')).toBeTruthy();
  });
  // golf's `finish` phase is DETECTED (it has a frame index and a still) but no
  // metric in the skill declares `phase: "finish"` - `finishHold` was deferred for
  // want of ground truth to tune `dropMargin`. So a diff for it never arrives, and
  // the pending row that means "the comparison hasn't landed yet" used to sit there
  // forever on a completed attempt.
  it('never waits on a comparison for a phase the skill measures nothing in', () => {
    const measured = {
      spineTilt: { phase: 'address', userValue: 32, referenceMean: 35, referenceRange: [31, 39] as [number, number], deltaFromMean: -3, inBand: true },
      handHeightAtTop: { phase: 'top', userValue: 1.5, referenceMean: 1.5, referenceRange: [1.4, 1.6] as [number, number], deltaFromMean: 0, inBand: true },
      headSway: { phase: 'impact', userValue: -0.04, referenceMean: -0.04, referenceRange: [-0.1, 0.02] as [number, number], deltaFromMean: 0, inBand: true },
    };
    render(<AttemptComparisonCard attempt={{ ...attempt, diffs: measured as unknown as AttemptView['diffs'] }} skillContent={content} />);
    openBreakdown();
    // Also matches its ReplayHero chip - see the previous test's comment.
    expect(screen.getAllByText('Finish').length).toBeGreaterThan(0);
    expect(screen.queryByText('Comparing to reference…')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /^Finish,/ }));
    expect(screen.getAllByText('Not measured for this skill yet').length).toBeGreaterThan(0);
  });
  it('still waits on a measured phase whose comparison has not landed', () => {
    render(<AttemptComparisonCard attempt={{ ...attempt, status: 'analyzing', diffs: null, coachOutput: null }} skillContent={content} />);
    openBreakdown();
    // address / top / impact only - `finish` is excluded because nothing measures it.
    expect(screen.getByText('Coaching is on its way')).toBeTruthy();
  });
  it('does not pretend failed attempts are still getting coaching', () => {
    // No `openBreakdown()` - the pending row is above the tap now, so this
    // is asserting on the actual visible first screen, not a section that
    // would be null anyway because it's collapsed.
    render(<AttemptComparisonCard attempt={{ ...attempt, status: 'error', diffs: null, coachOutput: null }} skillContent={content} />);
    expect(screen.queryByText('Getting your coaching feedback…')).toBeNull();
  });
  it('guards mismatched skill content without rendering incorrect measurements', () => {
    render(<AttemptComparisonCard attempt={attempt} skillContent={{ ...content, id: 'basketball-free-throw' }} />);
    expect(screen.getByText(/different skill/)).toBeTruthy();
    expect(screen.queryByText('32°')).toBeNull();
  });
  it('waits for content when the measurements arrive first', () => {
    expect(() => render(<AttemptComparisonCard attempt={attempt} skillContent={null} />)).not.toThrow();
    expect(screen.queryByText('Spine tilt at address')).toBeNull();
  });
  it('renders known drills under one section heading, and skips unresolved names', () => {
    render(<AttemptComparisonCard attempt={{ ...attempt, coachOutput: { ...attempt.coachOutput!, drillNames: ['Steady head', 'unknown'], drillRationale: 'Both target head stability.' } }} skillContent={{ ...content, drillCatalog: [{ name: 'Steady head', why: 'Build consistency.', how: 'Practice slowly.', fixes: [] }] }} />);
    openBreakdown();
    expect(screen.getByText('Suggested drills')).toBeTruthy();
    expect(screen.getByText('Both target head stability.')).toBeTruthy();
    expect(screen.getByText('Steady head')).toBeTruthy();
    // The "how" text is behind a toggle - open it first
    fireEvent.click(screen.getByRole('button', { name: 'How' }));
    expect(screen.getByText('Practice slowly.')).toBeTruthy();
    expect(screen.queryByText('unknown')).toBeNull();
  });
  it('renders the drills section with no rationale line when the attempt predates it', () => {
    render(<AttemptComparisonCard attempt={{ ...attempt, coachOutput: { ...attempt.coachOutput!, drillNames: ['Steady head'] } }} skillContent={{ ...content, drillCatalog: [{ name: 'Steady head', why: 'Build consistency.', how: 'Practice slowly.', fixes: [] }] }} />);
    openBreakdown();
    expect(screen.getByText('Suggested drills')).toBeTruthy();
    expect(screen.getByText('Steady head')).toBeTruthy();
  });
});

describe('measurements and processing', () => {
  it('shows a degree metric as a side and a track, never the angle itself', () => {
    render(<MetricRow name="spineTilt" metrics={content.metrics} diff={{ ...attempt.diffs!.spineTilt, referenceRange: [35, 35], inBand: false }} />);
    expect(screen.queryByText(/°/)).toBeNull();
    // 32 against a single-clip reference of 35: below it. A side, not "Focus here".
    expect(screen.getByText('Below the range')).toBeTruthy();
    expect(screen.getByTestId('band-track')).toBeTruthy();
  });
  it("names the side in the skill's own body terms when it authors them", () => {
    const metrics = [{ name: 'elbowAngleAtContact', label: 'Elbow extension at contact', unit: 'deg' as const, directions: { above: { label: 'Straighter arm' }, below: { label: 'More bent arm' } } }];
    render(<MetricRow name="elbowAngleAtContact" metrics={metrics} diff={{ phase: 'contact', userValue: 152, referenceMean: 126, referenceRange: [101, 151], deltaFromMean: 26, inBand: false }} />);
    // Verdict plus the right end of the track: the flaw's side, twice.
    expect(screen.getAllByText(/Straighter arm/)).toHaveLength(2);
    expect(screen.getByText('← More bent arm')).toBeTruthy();
    expect(screen.queryByText('Focus here')).toBeNull();
  });
  it('uses words, not a number, for an out-of-range non-degree metric, and still draws the track', () => {
    const headSway = { phase: 'impact', userValue: -0.04, referenceMean: -0.04, referenceRange: [-0.1, -0.1] as [number, number], deltaFromMean: 0, inBand: false };
    render(<MetricRow name="headSway" metrics={content.metrics} diff={headSway} />);
    // No "Reference -0.1" and no bare value any more (word-cut round 2) -
    // ratio units used to print both; now no unit ever prints a number here.
    expect(screen.queryByText(/Reference/)).toBeNull();
    expect(screen.getByText('Above the range')).toBeTruthy();
    expect(screen.getByTestId('band-track')).toBeTruthy();
  });
  it('renders no digits at all, for deg, s and ratio units, while still drawing the band track and both direction labels', () => {
    // One metric per unit, each authoring `directions` - golf's own metrics
    // don't (they fall back to "Above/Below the range", covered above), so
    // this uses synthetic metrics the same way the body-terms test above does.
    const degMetric = [{ name: 'elbowAngleAtContact', label: 'Elbow extension at contact', unit: 'deg' as const, directions: { above: { label: 'Straighter arm' }, below: { label: 'More bent arm' } } }];
    const secondsMetric = [{ name: 'holdTime', label: 'Hold time', unit: 's' as const, directions: { above: { label: 'Held too long' }, below: { label: 'Released too early' } } }];
    const ratioMetric = [{ name: 'stanceRatio', label: 'Stance width', unit: 'ratio' as const, directions: { above: { label: 'Wider stance' }, below: { label: 'Narrower stance' } } }];
    const cases = [
      { metrics: degMetric, name: 'elbowAngleAtContact', diff: { phase: 'contact', userValue: 152, referenceMean: 126, referenceRange: [101, 151] as [number, number], deltaFromMean: 26, inBand: false } },
      { metrics: secondsMetric, name: 'holdTime', diff: { phase: 'finish', userValue: 1.4, referenceMean: 0.7, referenceRange: [0.5, 0.9] as [number, number], deltaFromMean: 0.7, inBand: false } },
      { metrics: ratioMetric, name: 'stanceRatio', diff: { phase: 'address', userValue: 1.6, referenceMean: 1.1, referenceRange: [0.9, 1.3] as [number, number], deltaFromMean: 0.5, inBand: false } },
    ];
    for (const { metrics, name, diff } of cases) {
      cleanup();
      const { container } = render(<MetricRow name={name} metrics={metrics} diff={diff} />);
      expect(container.textContent).not.toMatch(/\d/);
      expect(screen.getByTestId('band-track')).toBeTruthy();
      expect(screen.getByText(/^←/)).toBeTruthy();
      expect(screen.getByText(/→$/)).toBeTruthy();
    }
  });
  it.each(['pending', 'tracking', 'processing', 'analyzing', 'complete'] as const)('renders the real %s stage', (status) => {
    render(<ProcessingBar status={status} />);
    expect(screen.getByRole('progressbar', { name: 'Attempt processing' })).toBeTruthy();
    expect(screen.getByText(status === 'complete' ? 'Ready to review' : 'Finding your next step')).toBeTruthy();
  });
  // Installed builds read processing_status straight from the API: a status
  // missing from STAGE_COPY renders as blank stage text.
  it('names the server tracking stage, and places it after pending', () => {
    render(<ProcessingBar status="tracking" />);
    expect(screen.getByText('Tracking your swing')).toBeTruthy();
    expect(screen.getByRole('progressbar', { name: 'Attempt processing' }).firstElementChild?.getAttribute('style')).toContain('40%');
  });
  it('shows a processing failure with actionable copy', () => {
    render(<ProcessingBar status="error" />);
    expect(screen.getByText('Let’s try that again')).toBeTruthy();
    expect(screen.getByText(/re-record a fresh clip/)).toBeTruthy();
  });
});

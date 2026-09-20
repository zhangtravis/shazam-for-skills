// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { POSE_CONNECTIONS } from 'pipeline';
import type { PhaseFeedback, ReferenceFrames, StillUrls } from '../lib/api';
import type { ReplayEntry } from '../lib/replayStore';
import ReplayHero from './ReplayHero';

// One shared fake player, so a test can fire the events expo-video would
// (timeUpdate, statusChange) and read back what the hero told it to do.
const video = vi.hoisted(() => {
  type Listener = (payload: any) => void;
  const listeners = new Map<string, Set<Listener>>();
  const player = {
    play: () => {}, pause: () => {}, currentTime: 0, playbackRate: 1, muted: false, timeUpdateEventInterval: 0, videoTrack: null as unknown,
    addListener(event: string, fn: Listener) {
      if (!listeners.has(event)) listeners.set(event, new Set());
      listeners.get(event)!.add(fn);
      return { remove: () => listeners.get(event)!.delete(fn) };
    },
  };
  const emit = (event: string, payload: unknown) => listeners.get(event)?.forEach((fn) => fn(payload));
  return { player, listeners, emit };
});

vi.mock('expo-video', () => ({
  useVideoPlayer: (_uri: string, setup?: (p: typeof video.player) => void) => { setup?.(video.player); return video.player; },
  VideoView: () => <div data-testid="video" />,
}));
// Reports a portrait 9:16 still, the shape of a phone clip, as soon as it
// mounts; a URI containing "degenerate" reports 0x0.
vi.mock('expo-image', () => ({
  Image: ({ source, accessibilityLabel, onLoad, testID }: any) => (
    <img src={source.uri} alt={accessibilityLabel} data-testid={testID} ref={(el) => { if (el) onLoad?.({ source: source.uri.includes('degenerate') ? { width: 0, height: 0 } : { width: 1080, height: 1920 } }); }} />
  ),
}));
vi.mock('../lib/api', () => ({ listSkills: vi.fn().mockResolvedValue([]) }));
const readReplay = vi.hoisted(() => vi.fn<(id: string) => ReplayEntry | null>());
vi.mock('../lib/replayStore', () => ({ readReplay }));

const PHASES = ['setup', 'dip', 'release', 'followThrough'];
const LEFT_SHOULDER = 11, RIGHT_SHOULDER = 12, LEFT_HIP = 23, RIGHT_HIP = 24;

function pose(): Array<[number, number]> {
  const points = Array.from({ length: 33 }, () => [0.5, 0.45] as [number, number]);
  points[LEFT_SHOULDER] = [0.45, 0.3];
  points[RIGHT_SHOULDER] = [0.55, 0.3];
  points[LEFT_HIP] = [0.46, 0.55];
  points[RIGHT_HIP] = [0.54, 0.55];
  return points;
}
function frames(side: string, points = pose()): ReferenceFrames {
  return { side, frames: Object.fromEntries(PHASES.map((p) => [p, points])) };
}
function hipless(): Array<[number, number]> {
  const points = pose();
  delete (points as unknown as Record<number, unknown>)[LEFT_HIP];
  delete (points as unknown as Record<number, unknown>)[RIGHT_HIP];
  return points;
}

const clean = (cue: string): PhaseFeedback => ({ severity: 'good', headline: 'h', observation: 'o', whyItMatters: null, correction: null, priorityJoint: null, cue });
const feedback: Partial<Record<string, PhaseFeedback>> = {
  setup: clean('Stay loose'),
  dip: clean('Sink the hips'),
  release: { severity: 'major', headline: 'h', observation: 'o', whyItMatters: 'w', correction: 'c', priorityJoint: 'elbow', cue: 'Drive the elbow up' },
  followThrough: clean('Hold the finish'),
};
const stills: StillUrls = { setup: '/you-setup.jpg', dip: '/you-dip.jpg', release: '/you-release.jpg', followThrough: '/you-ft.jpg' };
const referenceStills: StillUrls = { setup: '/ref-setup.jpg', dip: '/ref-dip.jpg', release: '/ref-release.jpg', followThrough: '/ref-ft.jpg' };
const replay: ReplayEntry = { videoUri: 'file:///clip.mov', phaseSeekMs: { setup: 200, dip: 900, release: 1500, followThrough: 2100 }, savedAt: 1 };

function renderHero(over: Partial<React.ComponentProps<typeof ReplayHero>> = {}) {
  return render(
    <ReplayHero
      attemptId="att-1" phaseOrder={PHASES} focusPhase="release" feedback={feedback}
      athleteFrames={frames('right')} referenceFrames={frames('right')} athleteSide="right"
      stillUrls={stills} referenceStillUrls={referenceStills} {...over}
    />,
  );
}

/** react-native-web reports layout through a ResizeObserver, which jsdom
 * lacks; call the handler it attaches to the node directly. */
function layOut(testId: string, width: number, height: number) {
  const node = screen.getByTestId(testId) as unknown as { __reactLayoutHandler: (e: unknown) => void };
  act(() => node.__reactLayoutHandler({ nativeEvent: { layout: { x: 0, y: 0, width, height } } }));
}

let warn: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  video.listeners.clear();
  Object.assign(video.player, { currentTime: 0, playbackRate: 1, muted: false, videoTrack: null });
  warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); readReplay.mockReset(); });

describe('ReplayHero - picking video or flipbook', () => {
  it('plays the local clip, muted, when the replay index has it', () => {
    readReplay.mockReturnValue(replay);
    renderHero();
    expect(screen.getByTestId('video')).toBeTruthy();
    expect(screen.queryByAltText('YOU phase frame')).toBeNull();
    expect(video.player.muted).toBe(true);
    expect(readReplay).toHaveBeenCalledWith('att-1');
  });

  it('shows the focus phase still when the clip is gone', () => {
    readReplay.mockReturnValue(null);
    renderHero();
    expect(screen.queryByTestId('video')).toBeNull();
    expect((screen.getByAltText('YOU phase frame') as HTMLImageElement).getAttribute('src')).toBe('/you-release.jpg');
  });

  it('falls back to stills, with a warning, when the focus phase has no seek time', () => {
    readReplay.mockReturnValue({ ...replay, phaseSeekMs: { setup: 200 } });
    renderHero();
    expect(screen.queryByTestId('video')).toBeNull();
    expect(screen.getByAltText('YOU phase frame')).toBeTruthy();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('att-1'));
  });

  it('falls back to stills and logs the attempt when the video errors', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    readReplay.mockReturnValue(replay);
    renderHero();
    act(() => video.emit('statusChange', { status: 'error', error: { message: 'decode failed' } }));
    expect(screen.queryByTestId('video')).toBeNull();
    expect(screen.getByAltText('YOU phase frame')).toBeTruthy();
    expect(error).toHaveBeenCalledWith('[ReplayHero] video failed for', 'att-1', { message: 'decode failed' });
  });
});

describe('ReplayHero - chips', () => {
  it('chips row allows wrapping so all are reachable at phone width', () => {
    readReplay.mockReturnValue(null);
    renderHero();
    // Find the chips container (parent of all phase-chip elements)
    const chips = screen.getAllByTestId('phase-chip');
    expect(chips.length).toBe(4); // Four phases
    const chipsContainer = chips[0].parentElement;
    const style = window.getComputedStyle(chipsContainer!);
    expect(style.flexWrap).toBe('wrap');
    expect(style.flexDirection).toBe('row');
  });

  it('shows one chip per phase, with the focus phase selected, and selects another on press', () => {
    readReplay.mockReturnValue(null);
    renderHero();
    for (const label of ['Setup', 'Dip', 'Release', 'Follow Through']) expect(screen.getByRole('button', { name: label })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Release' }).getAttribute('aria-selected')).toBe('true');
    expect(screen.getByRole('button', { name: 'Setup' }).getAttribute('aria-selected')).toBe('false');
    fireEvent.click(screen.getByRole('button', { name: 'Dip' }));
    expect(screen.getByRole('button', { name: 'Dip' }).getAttribute('aria-selected')).toBe('true');
    expect(screen.getByAltText('YOU phase frame').getAttribute('src')).toBe('/you-dip.jpg');
    expect(screen.getByText('Sink the hips')).toBeTruthy();
  });

  it('pauses the clip on the chosen phase frame in video mode', () => {
    readReplay.mockReturnValue(replay);
    const pause = vi.spyOn(video.player, 'pause');
    renderHero();
    fireEvent.click(screen.getByRole('button', { name: 'Follow Through' }));
    expect(pause).toHaveBeenCalled();
    expect(video.player.currentTime).toBeCloseTo(2.1);
    // A seek past the focus frame must not snap back to it.
    act(() => video.emit('timeUpdate', { currentTime: 2.1 }));
    expect(video.player.currentTime).toBeCloseTo(2.1);
  });

  it('with no focus phase yet, selects the first phase and plays through without freezing', () => {
    readReplay.mockReturnValue(replay);
    renderHero({ focusPhase: null, feedback: undefined });
    expect(screen.getByRole('button', { name: 'Setup' }).getAttribute('aria-selected')).toBe('true');
    act(() => video.emit('timeUpdate', { currentTime: 1.5 }));
    expect(video.player.playbackRate).toBe(1);
    expect(video.player.currentTime).toBe(0);
  });
});

describe('ReplayHero - freeze and cue', () => {
  it('slows near the focus frame, then freezes on it and shows its cue', () => {
    readReplay.mockReturnValue(replay);
    renderHero();
    expect(screen.queryByText('Drive the elbow up')).toBeNull();
    act(() => video.emit('timeUpdate', { currentTime: 1.2 }));
    expect(video.player.playbackRate).toBe(0.25);
    expect(screen.queryByText('Drive the elbow up')).toBeNull();
    act(() => video.emit('timeUpdate', { currentTime: 1.52 }));
    expect(video.player.currentTime).toBeCloseTo(1.5);
    expect(screen.getByText('Drive the elbow up')).toBeTruthy();
  });

  it('Replay restarts from the top at normal speed and hides the cue', () => {
    readReplay.mockReturnValue(replay);
    const play = vi.spyOn(video.player, 'play');
    renderHero();
    act(() => video.emit('timeUpdate', { currentTime: 1.5 }));
    fireEvent.click(screen.getByRole('button', { name: 'Replay' }));
    expect(video.player.currentTime).toBe(0);
    expect(video.player.playbackRate).toBe(1);
    expect(play).toHaveBeenCalled();
    expect(screen.queryByText('Drive the elbow up')).toBeNull();
  });
});

describe('ReplayHero - late focus', () => {
  it('freezes on the focus frame when coaching lands after the clip has played past it', () => {
    readReplay.mockReturnValue(replay);
    const { rerender } = renderHero({ focusPhase: null, feedback: undefined });
    // The clip ran to its end before any focus existed (no listener yet, so
    // the fake player's clock is moved by hand, as expo-video's would be).
    video.player.currentTime = 3;
    act(() => video.emit('timeUpdate', { currentTime: 3 }));
    rerender(
      <ReplayHero
        attemptId="att-1" phaseOrder={PHASES} focusPhase="release" feedback={feedback}
        athleteFrames={frames('right')} referenceFrames={frames('right')} athleteSide="right"
        stillUrls={stills} referenceStillUrls={referenceStills}
      />,
    );
    expect(video.player.currentTime).toBeCloseTo(1.5);
    expect(screen.getByText('Drive the elbow up')).toBeTruthy();
  });

  it('does not freeze early when coaching lands before the clip reaches the focus frame', () => {
    readReplay.mockReturnValue(replay);
    const { rerender } = renderHero({ focusPhase: null, feedback: undefined });
    video.player.currentTime = 0.4;
    rerender(
      <ReplayHero
        attemptId="att-1" phaseOrder={PHASES} focusPhase="release" feedback={feedback}
        athleteFrames={frames('right')} referenceFrames={frames('right')} athleteSide="right"
        stillUrls={stills} referenceStillUrls={referenceStills}
      />,
    );
    expect(video.player.currentTime).toBeCloseTo(0.4);
    expect(screen.queryByText('Drive the elbow up')).toBeNull();
  });
});

describe('ReplayHero - aspect sources', () => {
  it('warns when there is no reference still to measure, since the ghost cannot be placed', () => {
    readReplay.mockReturnValue(null);
    renderHero({ referenceStillUrls: null });
    layOut('replay-frame', 300, 400);
    expect(screen.queryByTestId('ghost-bone')).toBeNull();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('no reference still'));
  });

  it('warns when there is no athlete still to measure', () => {
    readReplay.mockReturnValue(null);
    renderHero({ stillUrls: null });
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('no athlete still'));
  });

  it('warns when a still reports a degenerate size', () => {
    readReplay.mockReturnValue(null);
    renderHero({ referenceStillUrls: { setup: '/degenerate.jpg', dip: null, release: null, followThrough: null } });
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('no usable size'));
  });

  it('prefers the upright still over a pre-rotation landscape video track', () => {
    readReplay.mockReturnValue(replay);
    video.player.videoTrack = { size: { width: 1920, height: 1080 } };
    renderHero();
    act(() => video.emit('timeUpdate', { currentTime: 1.5 }));
    layOut('replay-frame', 300, 400);
    // Portrait 9:16 in a 300x400 box paints 225x400 from x=37.5; the athlete's
    // right elbow (0.5, 0.45) lands at y=180, so the 14pt marker's top is 173.
    // A landscape aspect would put it at ~184.6.
    expect((screen.getByTestId('focus-you') as HTMLElement).style.top).toBe('173px');
  });
});

describe('ReplayHero - ghost', () => {
  it('draws the ghost over the frozen video frame', () => {
    readReplay.mockReturnValue(replay);
    renderHero();
    act(() => video.emit('timeUpdate', { currentTime: 1.5 }));
    layOut('replay-frame', 300, 400);
    expect(screen.getAllByTestId('ghost-bone')).toHaveLength(POSE_CONNECTIONS.length);
    expect(screen.getByTestId('focus-you')).toBeTruthy();
  });

  it('draws the ghost over the frozen frame', () => {
    readReplay.mockReturnValue(null);
    renderHero();
    layOut('replay-frame', 300, 400);
    expect(screen.getAllByTestId('ghost-bone')).toHaveLength(POSE_CONNECTIONS.length);
    expect(screen.getByTestId('focus-you')).toBeTruthy();
  });

  it('draws no ghost, and says why, when the athlete torso is missing', () => {
    readReplay.mockReturnValue(null);
    renderHero({ athleteFrames: frames('right', hipless()) });
    layOut('replay-frame', 300, 400);
    expect(screen.queryByTestId('ghost-bone')).toBeNull();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('att-1'));
  });

  it('draws no ghost while the clip is still playing', () => {
    readReplay.mockReturnValue(replay);
    renderHero();
    layOut('replay-frame', 300, 400);
    expect(screen.queryByTestId('ghost-bone')).toBeNull();
  });
});

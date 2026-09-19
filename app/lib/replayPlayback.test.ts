import { describe, expect, it } from 'vitest';
import { playbackStep, SLOW_RATE, SLOWDOWN_WINDOW_MS } from './replayPlayback';

describe('playbackStep', () => {
  it('plays at normal speed well before the focus frame', () => expect(playbackStep(0, 2000)).toEqual({ rate: 1, freeze: false }));
  it('slows inside the window before the focus frame', () => expect(playbackStep(2000 - SLOWDOWN_WINDOW_MS + 1, 2000)).toEqual({ rate: SLOW_RATE, freeze: false }));
  it('still plays at normal speed exactly at the window edge', () => expect(playbackStep(2000 - SLOWDOWN_WINDOW_MS, 2000)).toEqual({ rate: 1, freeze: false }));
  it('freezes at or past the focus frame', () => {
    expect(playbackStep(2000, 2000)).toEqual({ rate: SLOW_RATE, freeze: true });
    expect(playbackStep(2040, 2000)).toEqual({ rate: SLOW_RATE, freeze: true });
  });
  it('slows from the first frame when the focus frame sits inside the first window', () => {
    expect(playbackStep(0, SLOWDOWN_WINDOW_MS / 2)).toEqual({ rate: SLOW_RATE, freeze: false });
  });
});

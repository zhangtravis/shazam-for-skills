import { describe, expect, it } from 'vitest';
import type { AttemptView, MetricDiff, PhaseFeedback } from './api';
import { dayStreak, metricHistory, missInBandWidths, nextFocus, previousAttempt, trend } from './progress';

function d(userValue: number, range: [number, number] = [100, 150], phase = 'contact'): MetricDiff {
  const mean = (range[0] + range[1]) / 2;
  return { phase, userValue, referenceMean: mean, referenceRange: range, deltaFromMean: userValue - mean, inBand: userValue >= range[0] && userValue <= range[1] };
}

function attempt(id: string, createdAt: string, diffs: Record<string, MetricDiff> | null, skill = 'tennis-forehand'): AttemptView {
  return { attemptId: id, skill, status: 'complete', error: null, createdAt, extraction: null, diffs, coachOutput: null, stillUrls: null, reference: null };
}

const feedback = (over: Partial<PhaseFeedback>): PhaseFeedback => ({ severity: 'minor', headline: 'h', observation: 'o', whyItMatters: null, correction: null, priorityJoint: null, ...over });

describe('missInBandWidths', () => {
  it('is zero in band and scales the miss by the band width', () => {
    expect(missInBandWidths(d(120))).toBe(0);
    expect(missInBandWidths(d(160))).toBeCloseTo(0.2);
    expect(missInBandWidths(d(75))).toBeCloseTo(0.5);
  });
  it('counts any miss on a zero-width band as one width', () => {
    expect(missInBandWidths(d(40, [35, 35]))).toBe(1);
  });
});

describe('nextFocus', () => {
  const order = ['ready', 'backswingTop', 'contact', 'finish'];

  it('picks the metric furthest past its edge, relative to band width, with that phase correction', () => {
    const diffs = {
      stance: d(2.6, [0.25, 2.45], 'ready'), // 0.15 / 2.2 = 0.07 widths
      elbow: d(160, [100, 150], 'contact'), // 10 / 50 = 0.2 widths
    };
    const focus = nextFocus(diffs, { contact: feedback({ correction: 'Let the elbow give a little.' }) }, order);
    expect(focus).toEqual({ kind: 'fix', phase: 'contact', metric: 'elbow', side: 'above', cue: 'Let the elbow give a little.' });
  });

  it('on a clean rep, points at the first phase whose coach named what to work on next', () => {
    const diffs = { stance: d(1.2, [0.25, 2.45], 'ready'), elbow: d(120) };
    const fb = { finish: feedback({ severity: 'good', workOnNext: 'Finish higher.' }), contact: feedback({ severity: 'good', workOnNext: 'Stay long.' }) };
    expect(nextFocus(diffs, fb, order)).toEqual({ kind: 'refine', phase: 'contact', metric: null, side: null, cue: 'Stay long.' });
  });

  it('still names the fix before the coaching lands, with no cue yet', () => {
    expect(nextFocus({ elbow: d(90) }, undefined, order)).toMatchObject({ kind: 'fix', side: 'below', cue: null });
  });

  it('uses the coach cue from phase feedback', () => {
    const diffs = { elbow: d(160, [100, 150], 'contact') };
    const focus = nextFocus(diffs, { contact: feedback({ cue: 'Elbow up early', correction: 'Let the elbow give a little.' }) }, order);
    expect(focus).toEqual({ kind: 'fix', phase: 'contact', metric: 'elbow', side: 'above', cue: 'Elbow up early' });
  });

  it('is null with no diffs, or a clean rep the coach named nothing on', () => {
    expect(nextFocus(null, undefined, order)).toBeNull();
    expect(nextFocus({ elbow: d(120) }, {}, order)).toBeNull();
  });
});

describe('trend', () => {
  it('names the four in/out transitions', () => {
    expect(trend(d(120), d(130))).toBe('holding');
    expect(trend(d(160), d(130))).toBe('back-in');
    expect(trend(d(130), d(160))).toBe('slipped');
  });
  it('says closer or further when both are out, measured in band widths', () => {
    expect(trend(d(170), d(155))).toBe('closer');
    expect(trend(d(155), d(170))).toBe('further');
  });
  it('treats a change inside measurement noise as no change, not as progress', () => {
    expect(trend(d(160), d(159))).toBe('steady-out');
  });
});

describe('metricHistory / previousAttempt', () => {
  const attempts = [
    attempt('c', '2026-09-17T10:00:00Z', { elbow: d(152) }),
    attempt('a', '2026-09-15T10:00:00Z', { elbow: d(140) }),
    attempt('pending', '2026-09-16T10:00:00Z', null),
    attempt('b', '2026-09-16T12:00:00Z', { stance: d(1, [0, 2], 'ready') }),
    attempt('golf', '2026-09-17T09:00:00Z', { elbow: d(1) }, 'golf-iron-swing'),
  ];

  it('lists one metric oldest first, skipping attempts that did not measure it', () => {
    expect(metricHistory(attempts.filter((a) => a.skill === 'tennis-forehand'), 'elbow').map((p) => p.attemptId)).toEqual(['a', 'c']);
  });

  it('finds the previous measured attempt of the same skill only', () => {
    expect(previousAttempt(attempts, attempts[0]!)?.attemptId).toBe('b');
    expect(previousAttempt(attempts, attempts[1]!)).toBeNull();
  });
});

describe('dayStreak', () => {
  const at = (iso: string) => attempt(iso, iso, null);
  const now = new Date(2026, 8, 17, 20, 0);
  const local = (day: number, hour = 12) => new Date(2026, 8, day, hour).toISOString();

  it('counts consecutive practice days ending today', () => {
    expect(dayStreak([at(local(17)), at(local(16)), at(local(15)), at(local(13))], now)).toBe(3);
  });
  it('does not break the streak just because today has no attempt yet', () => {
    expect(dayStreak([at(local(16)), at(local(15))], now)).toBe(2);
  });
  it('is zero after a missed day, and counts several attempts on one day once', () => {
    expect(dayStreak([at(local(14))], now)).toBe(0);
    expect(dayStreak([at(local(17, 9)), at(local(17, 18))], now)).toBe(1);
  });
});

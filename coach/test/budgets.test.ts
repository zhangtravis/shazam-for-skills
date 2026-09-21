import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CUE_MAX_WORDS,
  FIELD_BUDGETS,
  applyFieldBudget,
  cueWithinBudget,
  requiredProse,
  withinBudget,
  withoutMeasuredValues,
} from '../src/budgets';

afterEach(() => vi.restoreAllMocks());

describe('cueWithinBudget', () => {
  it('keeps a cue at the budget, trimmed', () => {
    expect(cueWithinBudget('  Drive the elbow up before contact  ', 'contact')).toBe('Drive the elbow up before contact');
    expect(cueWithinBudget('one two three four five six seven eight', 'contact')).toBe('one two three four five six seven eight');
  });
  it('nulls an over-budget cue and says so', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(cueWithinBudget('one two three four five six seven eight nine', 'finish')).toBeNull();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('finish'));
  });
  it('treats null, undefined and blank as no cue, silently', () => {
    const warn = vi.spyOn(console, 'warn');
    expect(cueWithinBudget(null, 'ready')).toBeNull();
    expect(cueWithinBudget(undefined, 'ready')).toBeNull();
    expect(cueWithinBudget('   ', 'ready')).toBeNull();
    expect(warn).not.toHaveBeenCalled();
  });
  it('budget is eight words', () => expect(CUE_MAX_WORDS).toBe(8));
  it('nulls a cue that cites a measured value and says so, even within the word budget', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(cueWithinBudget('Open the elbow to 85 degrees', 'setup')).toBeNull();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('setup'));
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('measured value'));
  });
});

describe('withinBudget', () => {
  it('returns text that already fits, trimmed', () => {
    expect(withinBudget('  one two three  ', 5, 'observation', 'setup')).toBe('one two three');
  });
  it('treats null, undefined and blank as nothing to say, silently', () => {
    const warn = vi.spyOn(console, 'warn');
    expect(withinBudget(null, 5, 'observation', 'setup')).toBeNull();
    expect(withinBudget(undefined, 5, 'observation', 'setup')).toBeNull();
    expect(withinBudget('   ', 5, 'observation', 'setup')).toBeNull();
    expect(warn).not.toHaveBeenCalled();
  });
  it('trims to the first sentence when the full text overruns but the first sentence fits', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const text = 'This part held up well. It was the tightest measurement of the whole attempt by a wide margin.';
    expect(withinBudget(text, 6, 'observation', 'dip')).toBe('This part held up well.');
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('dip'));
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('observation'));
  });
  it('returns null, warned, when even the first sentence overruns the budget', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const text = 'This single long sentence keeps going well past the cap with no punctuation to trim it down to size at all.';
    expect(withinBudget(text, 6, 'observation', 'release')).toBeNull();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('release'));
  });
});

describe('withoutMeasuredValues', () => {
  it('passes digit-free text through unchanged', () => {
    expect(withoutMeasuredValues('Straighter than the reference.', 'observation', 'contact')).toBe('Straighter than the reference.');
  });
  it('treats null, undefined and blank as nothing to say', () => {
    expect(withoutMeasuredValues(null, 'observation', 'contact')).toBeNull();
    expect(withoutMeasuredValues(undefined, 'observation', 'contact')).toBeNull();
    expect(withoutMeasuredValues('   ', 'observation', 'contact')).toBeNull();
  });
  it('trims to the first sentence when a later sentence cites a value', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const text = 'Elbow is straighter than the reference. It measured 152 degrees against a mean of 126.';
    expect(withoutMeasuredValues(text, 'observation', 'contact')).toBe('Elbow is straighter than the reference.');
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('measured value'));
  });
  it('nulls, warned, when the first sentence itself cites a value', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(withoutMeasuredValues('Elbow measured 152 degrees against a mean of 126.', 'observation', 'contact')).toBeNull();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('contact'));
  });
});

describe('applyFieldBudget', () => {
  it('runs both checks in one pass: word budget first, then no-numbers', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    // Over budget AND numeric - only fits once trimmed to its first
    // sentence, and that first sentence is itself clean.
    const text = 'Elbow is straighter than the reference on this attempt. It measured 152 degrees, well past the reference mean of 126 degrees by a wide margin.';
    expect(applyFieldBudget(text, 'observation', 'contact')).toBe('Elbow is straighter than the reference on this attempt.');
    warn.mockRestore();
  });
  it('nulls a field whose first sentence is both over budget and numeric', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(applyFieldBudget('Elbow measured a full one hundred and fifty two degrees against the reference mean of 126 all told.', 'observation', 'contact')).toBeNull();
    warn.mockRestore();
  });
  it('uses the cap from FIELD_BUDGETS for the named field', () => {
    expect(FIELD_BUDGETS.headline).toBe(6);
    expect(FIELD_BUDGETS.observation).toBe(14);
    expect(FIELD_BUDGETS.whyItMatters).toBe(16);
    expect(FIELD_BUDGETS.correction).toBe(14);
    expect(FIELD_BUDGETS.keepDoing).toBe(12);
    expect(FIELD_BUDGETS.workOnNext).toBe(12);
    expect(FIELD_BUDGETS.overallFeedback).toBe(20);
    expect(FIELD_BUDGETS.drillRationale).toBe(12);
    expect(FIELD_BUDGETS.progressNote).toBe(12);
  });
});

describe('requiredProse', () => {
  it('returns the enforced value when it clears both checks', () => {
    expect(requiredProse('Elbow starts too closed', 'headline', 'setup')).toBe('Elbow starts too closed');
  });
  it('keeps the first sentence anyway when even that stays over budget, and warns', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const raw = 'This headline runs on for many more words than the six-word cap could ever allow it to.';
    const result = requiredProse(raw, 'headline', 'setup');
    expect(result).toBe(raw); // one sentence already - trimming to "the first sentence" is the whole string
    expect(result).not.toBeNull();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('required field'));
  });
  it('keeps the first sentence anyway when it still cites a number, and warns', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const raw = 'Elbow measured 152 degrees.';
    const result = requiredProse(raw, 'observation', 'contact');
    expect(result).toBe(raw);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('required field'));
  });
  it('returns empty text unchanged without warning', () => {
    const warn = vi.spyOn(console, 'warn');
    expect(requiredProse('   ', 'headline', 'setup')).toBe('');
    expect(warn).not.toHaveBeenCalled();
  });
});

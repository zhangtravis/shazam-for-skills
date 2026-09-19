import { afterEach, describe, expect, it, vi } from 'vitest';
import { CUE_MAX_WORDS, cueWithinBudget } from '../src/cue';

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
});

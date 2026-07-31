import { describe, expect, it } from 'vitest';
import { buildSystemPrompt } from '../src/prompt';
import { makeSkill } from './fixtures';

describe('buildSystemPrompt', () => {
  it('names the specific skill rather than hardcoding one sport', () => {
    const prompt = buildSystemPrompt(makeSkill());
    expect(prompt).toContain('Basketball Free Throw coach');
  });

  it('reads correctly for a differently-named skill with no other change', () => {
    const prompt = buildSystemPrompt({ ...makeSkill(), name: 'Soccer Penalty Kick' });
    expect(prompt).toContain('Soccer Penalty Kick coach');
    expect(prompt).not.toContain('basketball');
  });
});

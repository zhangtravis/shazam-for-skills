import { describe, expect, it, vi } from 'vitest';
import { classifyClip, MAX_CLASSIFY_IMAGES } from '../src/classify';
import type { CoachClient } from '../src/types';

const reply = (input: unknown, stop_reason = 'tool_use'): CoachClient => ({
  messages: { create: vi.fn().mockResolvedValue({ stop_reason, content: [{ type: 'tool_use', name: 'classify_movement', input }] }) },
});

describe('classifyClip', () => {
  it('returns the movement the model reported, with its own confidence', async () => {
    const client = reply({ movement: 'golf-iron-swing', confidence: 'high', evidence: 'Golf club, driving-range bay.' });
    await expect(classifyClip({ images: ['a', 'b'], client })).resolves.toEqual({
      movement: 'golf-iron-swing', confidence: 'high', evidence: 'Golf club, driving-range bay.',
    });
  });

  // The measured limit this whole design is built around: the model reads the
  // sport off the frames perfectly and the tennis STROKE unreliably, so the
  // tool's enum stops at "tennis" and the caller asks which stroke.
  it('offers tennis as a family, never a specific stroke', async () => {
    const client = reply({ movement: 'tennis', confidence: 'high', evidence: 'Racket, baseline, groundstroke.' });
    const result = await classifyClip({ images: ['a'], client });
    expect(result.movement).toBe('tennis');
    const params = vi.mocked(client.messages.create).mock.calls[0]![0] as { tools: Array<{ input_schema: { properties: { movement: { enum: string[] } } } }> };
    expect(params.tools[0]!.input_schema.properties.movement.enum).toEqual([
      'golf-iron-swing', 'basketball-free-throw', 'tennis', 'other',
    ]);
  });

  it('sends the frames as images in the order given, after one instruction', async () => {
    const client = reply({ movement: 'other', confidence: 'low', evidence: 'Someone walking.' });
    await classifyClip({ images: ['one', 'two', 'three'], client });
    const params = vi.mocked(client.messages.create).mock.calls[0]![0] as { messages: Array<{ content: Array<{ type: string; source?: { data: string } }> }> };
    const content = params.messages[0]!.content;
    expect(content[0]!.type).toBe('text');
    expect(content.slice(1).map((c) => c.source!.data)).toEqual(['one', 'two', 'three']);
  });

  // Every failure mode throws rather than guessing: the caller falls back to
  // asking the athlete, which is always correct, where a guessed skill is not.
  it('throws on a refusal, an empty response, or an unknown movement', async () => {
    await expect(classifyClip({ images: ['a'], client: reply({}, 'refusal') })).rejects.toThrow(/refused/);
    await expect(classifyClip({ images: ['a'], client: { messages: { create: vi.fn().mockResolvedValue({ stop_reason: 'end_turn', content: [] }) } } })).rejects.toThrow(/no tool_use/);
    await expect(classifyClip({ images: ['a'], client: reply({ movement: 'tennis-forehand' }) })).rejects.toThrow(/unusable movement/);
  });

  it('refuses to send no frames, or more than it can use', async () => {
    const client = reply({ movement: 'other', confidence: 'low', evidence: '' });
    await expect(classifyClip({ images: [], client })).rejects.toThrow(/no frames/);
    await expect(classifyClip({ images: Array(MAX_CLASSIFY_IMAGES + 1).fill('a'), client })).rejects.toThrow(/at most/);
    expect(client.messages.create).not.toHaveBeenCalled();
  });
});

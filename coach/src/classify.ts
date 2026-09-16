import Anthropic from '@anthropic-ai/sdk';
import type { CoachClient } from './types';

/**
 * Which movement a clip shows, from a handful of its own frames.
 *
 * Why a model and not the pose data: the pose says nothing about what is in
 * the athlete's hands, and that is most of the answer. Measured on 60 real
 * clips with labels (2026-09-16): this call got the SPORT right 60/60 -
 * golf, basketball and tennis are never confused - while pose-only features
 * computed from the same clips overlapped badly (golf and basketball both
 * read as "two hands, big vertical hand travel"; the best single-threshold
 * rule for forehand vs backhand scored 70%).
 *
 * What it deliberately does NOT decide: which TENNIS stroke. Forehand vs
 * one-handed backhand came back 53/60 overall on the same run, and every
 * error was a backhand called a forehand - confidently. Re-running the
 * tennis clips with frames sampled at the strike and an explicit description
 * of each stroke made it worse (18/26), so this returns `tennis` as a FAMILY
 * and the caller asks the athlete which stroke it was. A wrong skill that
 * looks certain is worse than one short question.
 */
export type ClipMovement = 'golf-iron-swing' | 'basketball-free-throw' | 'tennis' | 'other';

export interface ClipClassification {
  movement: ClipMovement;
  confidence: 'high' | 'medium' | 'low';
  /** What in the frames decided it - shown in logs, never to the athlete. */
  evidence: string;
}

export interface ClassifyClipOptions {
  /** Base64 JPEG frames, in time order. Two to five; more costs tokens
   * without adding accuracy on the clips measured. */
  images: string[];
  client?: CoachClient;
  apiKey?: string;
  model?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
}

const DEFAULT_MODEL = 'claude-sonnet-5';
const MAX_TOKENS = 500;
export const MAX_CLASSIFY_IMAGES = 5;

const TOOL = {
  name: 'classify_movement',
  description: 'Report which practised movement the frames show.',
  input_schema: {
    type: 'object' as const,
    properties: {
      movement: {
        type: 'string',
        enum: ['golf-iron-swing', 'basketball-free-throw', 'tennis', 'other'],
        description: 'The movement being practised. Use "tennis" for any tennis groundstroke - do not guess forehand or backhand. Use "other" for anything else, including a clip with no clear sports movement.',
      },
      confidence: { type: 'string', enum: ['high', 'medium', 'low'] },
      evidence: { type: 'string', description: 'One sentence: what in the frames decided it (the implement, the surroundings, the body action).' },
    },
    required: ['movement', 'confidence', 'evidence'],
  },
};

const PROMPT = 'These frames are in time order from one short clip of somebody practising a sports movement. Which movement is it?';

export async function classifyClip(opts: ClassifyClipOptions): Promise<ClipClassification> {
  if (opts.images.length === 0) throw new Error('classifyClip: no frames supplied');
  if (opts.images.length > MAX_CLASSIFY_IMAGES) {
    throw new Error(`classifyClip: ${opts.images.length} frames supplied, at most ${MAX_CLASSIFY_IMAGES} are used`);
  }
  const client: CoachClient = opts.client ?? new Anthropic({ apiKey: opts.apiKey, timeout: opts.timeoutMs ?? 20_000, maxRetries: 1 });
  const response = await client.messages.create({
    model: opts.model ?? DEFAULT_MODEL,
    max_tokens: MAX_TOKENS,
    tools: [TOOL],
    tool_choice: { type: 'tool', name: 'classify_movement' },
    messages: [{
      role: 'user',
      content: [
        { type: 'text', text: PROMPT },
        ...opts.images.map((data) => ({ type: 'image' as const, source: { type: 'base64' as const, media_type: 'image/jpeg' as const, data } })),
      ],
    }],
  }, { signal: opts.signal });

  // Same refusal handling as generateFeedback: Sonnet returns HTTP 200 with
  // stop_reason "refusal", which is a failure, not an answer.
  if (response.stop_reason === 'refusal') throw new Error('classifyClip: the model refused to answer');
  const block = response.content.find((b) => b.type === 'tool_use');
  if (!block) throw new Error('classifyClip: no tool_use block in the response');
  const input = (block.input ?? {}) as Partial<ClipClassification>;
  if (!input.movement || !['golf-iron-swing', 'basketball-free-throw', 'tennis', 'other'].includes(input.movement)) {
    throw new Error(`classifyClip: unusable movement ${JSON.stringify(input.movement)}`);
  }
  return {
    movement: input.movement,
    confidence: input.confidence ?? 'low',
    evidence: input.evidence ?? '',
  };
}

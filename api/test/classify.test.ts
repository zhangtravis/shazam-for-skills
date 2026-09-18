import { describe, expect, it, vi, beforeEach } from 'vitest';
import type { SupabaseStore } from 'supabase-client';
import { buildServer } from '../src/server';
import { MAX_CLASSIFY_IMAGE_CHARS } from '../src/routes/classify';

const MAX_CLASSIFY_IMAGES = 5;

const classifyClip = vi.hoisted(() => vi.fn());
vi.mock('coach', () => ({ classifyClip, MAX_CLASSIFY_IMAGES: 5 }));

const store = { listSkills: vi.fn() } as unknown as SupabaseStore;
const queue = {} as never;
const post = (images: unknown) => buildServer(store, queue).inject({ method: 'POST', url: '/v1/clip-classification', payload: { images } });

describe('POST /v1/clip-classification', () => {
  beforeEach(() => {
    classifyClip.mockReset();
    vi.mocked(store.listSkills).mockResolvedValue(['basketball-free-throw', 'golf-iron-swing', 'tennis-forehand', 'tennis-backhand-one-handed']);
  });

  it('names the skill when the movement implies exactly one', async () => {
    classifyClip.mockResolvedValue({ movement: 'golf-iron-swing', confidence: 'high', evidence: 'club' });
    const res = await post(['aaa', 'bbb']);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ skill: 'golf-iron-swing', choices: [], movement: 'golf-iron-swing', confidence: 'high' });
  });

  // The measured limit: the model reads the sport reliably and the tennis
  // stroke unreliably (coach/src/classify.ts), so tennis comes back as a
  // question with the two strokes, never as a guess.
  it('asks which stroke when the movement is tennis', async () => {
    classifyClip.mockResolvedValue({ movement: 'tennis', confidence: 'high', evidence: 'racket' });
    expect((await post(['aaa'])).json()).toEqual({
      skill: null, choices: ['tennis-forehand', 'tennis-backhand-one-handed'], movement: 'tennis', confidence: 'high',
    });
  });

  it('offers every available skill when the clip is none of them', async () => {
    classifyClip.mockResolvedValue({ movement: 'other', confidence: 'low', evidence: 'someone walking' });
    const body = (await post(['aaa'])).json();
    expect(body.skill).toBeNull();
    expect(body.choices).toEqual(['basketball-free-throw', 'golf-iron-swing', 'tennis-forehand', 'tennis-backhand-one-handed']);
  });

  // A deployment without a skill's reference data must not be told to use it:
  // the app would fail later at getReferenceBand with a 404.
  it('never names a skill this deployment has no data for', async () => {
    vi.mocked(store.listSkills).mockResolvedValue(['basketball-free-throw']);
    classifyClip.mockResolvedValue({ movement: 'golf-iron-swing', confidence: 'high', evidence: 'club' });
    const body = (await post(['aaa'])).json();
    expect(body.skill).toBeNull();
    expect(body.choices).toEqual(['basketball-free-throw']);
  });

  it('degrades to 503 rather than guessing when the model call fails', async () => {
    classifyClip.mockRejectedValue(new Error('timeout'));
    expect((await post(['aaa'])).statusCode).toBe(503);
  });

  // What the phone actually sends: PoseExtractor.extractStills writes each
  // frame of a 720p clip as a JPEG at quality 0.9. Encoded with the same
  // encoder (ImageIO), real 720p frames came to 140-241 KB - up to 321,234
  // base64 characters each. The route used to cap a frame at 200,000
  // characters inside Fastify's 1 MiB default body, so four real frames got
  // a 413, the app read that as "cannot tell" and asked every time
  // (2026-09-17).
  it('accepts four frames the size a phone really sends', async () => {
    classifyClip.mockResolvedValue({ movement: 'golf-iron-swing', confidence: 'high', evidence: 'club' });
    const res = await post(Array(4).fill('a'.repeat(321_234)));
    expect(res.statusCode).toBe(200);
    expect(res.json().skill).toBe('golf-iron-swing');
  });

  it('accepts the most frames allowed, each at the size cap', async () => {
    classifyClip.mockResolvedValue({ movement: 'golf-iron-swing', confidence: 'high', evidence: 'club' });
    expect((await post(Array(MAX_CLASSIFY_IMAGES).fill('a'.repeat(MAX_CLASSIFY_IMAGE_CHARS)))).statusCode).toBe(200);
  });

  it('rejects a body that is not 1-5 base64 frames', async () => {
    expect((await post([])).statusCode).toBe(400);
    expect((await post(Array(6).fill('a'))).statusCode).toBe(400);
    expect((await post(['a'.repeat(MAX_CLASSIFY_IMAGE_CHARS + 1)])).statusCode).toBe(400);
    expect((await post([42])).statusCode).toBe(400);
    expect(classifyClip).not.toHaveBeenCalled();
  });
});

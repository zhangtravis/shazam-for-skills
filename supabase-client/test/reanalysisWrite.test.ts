/**
 * `updatePoseExtractionAnalysis` exists so a reference extraction can be
 * re-derived from its own stored landmarks after phase detection changes.
 * The property that matters, and that no integration test would catch until
 * the data was already gone, is that it NEVER touches `landmarks`: those are
 * raw instrument output, they are the only thing on the row that cannot be
 * recomputed, and overwriting them would be unrecoverable without a
 * re-extraction on a device. Same fake-builder approach as
 * batchReads.test.ts - what matters is the SHAPE of the call.
 */
import { describe, expect, it, vi } from 'vitest';
import { SupabaseStore } from '../src/SupabaseStore';

function storeWith(client: unknown): SupabaseStore {
  process.env.SUPABASE_URL ??= 'https://example.supabase.co';
  process.env.SUPABASE_SECRET_KEY ??= 'sb_secret_example';
  const store = new SupabaseStore('service');
  (store as unknown as { client: unknown }).client = client;
  return store;
}

function updateClient(result: { data: unknown; error: { message: string } | null }) {
  const state: { payload?: Record<string, unknown>; eqColumn?: string; eqValue?: unknown } = {};
  const builder: Record<string, unknown> = {
    update: vi.fn((payload: Record<string, unknown>) => { state.payload = payload; return builder; }),
    eq: vi.fn((column: string, value: unknown) => { state.eqColumn = column; state.eqValue = value; return builder; }),
    select: vi.fn(() => builder),
    single: vi.fn(async () => result),
  };
  return { state, builder, client: { from: vi.fn(() => builder) } };
}

const ANALYSIS = {
  keyFrames: { setup: 72, dip: 90, release: 134, followThrough: 141 },
  features: { elbowAngle: { phase: 'setup', value: 118.4 } },
  shootingSide: 'right',
  fps: 24,
  canonicalYawDegrees: -3.2,
} as unknown as Parameters<SupabaseStore['updatePoseExtractionAnalysis']>[1];

describe('updatePoseExtractionAnalysis', () => {
  it('never writes landmarks - they are the one column that cannot be recomputed', async () => {
    const { state, client } = updateClient({ data: { id: 'x' }, error: null });
    await storeWith(client).updatePoseExtractionAnalysis('x', ANALYSIS);
    expect(state.payload).toBeDefined();
    expect(Object.keys(state.payload!)).not.toContain('landmarks');
  });

  it('writes exactly the derived columns, and targets the one row by id', async () => {
    const { state, client } = updateClient({ data: { id: 'abc' }, error: null });
    await storeWith(client).updatePoseExtractionAnalysis('abc', ANALYSIS);
    expect(Object.keys(state.payload!).sort()).toEqual(
      ['canonical_yaw_degrees', 'features', 'fps', 'key_frames', 'shooting_side'],
    );
    expect(state.payload!.key_frames).toEqual(ANALYSIS.keyFrames);
    expect(state.eqColumn).toBe('id');
    expect(state.eqValue).toBe('abc');
  });

  it('throws with the row id in the message rather than returning a silent null', async () => {
    const { client } = updateClient({ data: null, error: { message: 'permission denied' } });
    await expect(storeWith(client).updatePoseExtractionAnalysis('row-7', ANALYSIS))
      .rejects.toThrow(/updatePoseExtractionAnalysis\(row-7\): permission denied/);
  });
});

it('updates moved phases and their seek times in one row update', async () => {
  const { state, builder, client } = updateClient({ data: { id: 'tracked' }, error: null });
  await storeWith(client).updatePoseExtractionAnalysis('tracked', { ...ANALYSIS, phaseSeekMs: { release: 5600 } } as any);
  expect(builder.update).toHaveBeenCalledTimes(1);
  expect(state.payload).toMatchObject({ key_frames: ANALYSIS.keyFrames, phase_seek_ms: { release: 5600 } });
});

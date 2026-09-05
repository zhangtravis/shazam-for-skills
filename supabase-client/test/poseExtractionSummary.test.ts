/**
 * `pose_extractions.landmarks` is every frame's raw image+world coordinates -
 * measured at 2.73 MB for a 600-frame clip. Any read path that does not draw
 * a skeleton must not pull it: `GET /v1/attempts?skill=...` used to fetch it
 * TWICE per attempt, used it zero times, and died with
 * "canceling statement due to statement timeout".
 *
 * These tests pin the projection itself, since that is the whole fix - the
 * query shape is invisible in an integration test that only checks the JSON
 * that comes back.
 */
import { describe, expect, it, vi } from 'vitest';
import { POSE_EXTRACTION_SUMMARY_COLUMNS, SupabaseStore } from '../src/SupabaseStore';

/** Minimal PostgREST builder double: records the `select` it was handed and
 * resolves like a real one at the end of the chain. */
function fakeClient(row: unknown = null) {
  const calls: string[] = [];
  const builder: Record<string, unknown> = {
    select: vi.fn((columns: string) => {
      calls.push(columns);
      return builder;
    }),
    eq: vi.fn(() => builder),
    order: vi.fn(() => builder),
    limit: vi.fn(() => builder),
    maybeSingle: vi.fn(async () => ({ data: row, error: null })),
  };
  return { calls, client: { from: vi.fn(() => builder) } };
}

function storeWith(client: unknown): SupabaseStore {
  process.env.SUPABASE_URL ??= 'https://example.supabase.co';
  process.env.SUPABASE_SECRET_KEY ??= 'sb_secret_example';
  const store = new SupabaseStore('service');
  (store as unknown as { client: unknown }).client = client;
  return store;
}

describe('POSE_EXTRACTION_SUMMARY_COLUMNS', () => {
  it('does not include landmarks - that is the entire point', () => {
    expect(POSE_EXTRACTION_SUMMARY_COLUMNS).not.toContain('landmarks');
  });

  // Every field api/'s AttemptView and reference-clip views actually read.
  // If a view starts reading a new column, this list is what has to grow -
  // and a missing column reads as `undefined`, not as an error.
  it('includes every column the API read paths use', () => {
    for (const column of ['id', 'clip_id', 'fps', 'shooting_side', 'key_frames', 'features', 'canonical_yaw_degrees', 'created_at']) {
      expect(POSE_EXTRACTION_SUMMARY_COLUMNS).toContain(column);
    }
  });
});

describe('summary reads', () => {
  it('getLatestPoseExtractionSummary selects the summary columns, never *', async () => {
    const { calls, client } = fakeClient({ id: 'extraction-1' });

    await storeWith(client).getLatestPoseExtractionSummary('clip-1');

    expect(calls).toEqual([POSE_EXTRACTION_SUMMARY_COLUMNS]);
    expect(calls[0]).not.toBe('*');
  });

  it('getPoseExtractionSummaryById selects the summary columns, never *', async () => {
    const { calls, client } = fakeClient({ id: 'extraction-1' });

    await storeWith(client).getPoseExtractionSummaryById('extraction-1');

    expect(calls).toEqual([POSE_EXTRACTION_SUMMARY_COLUMNS]);
  });

  // The landmark-carrying reads still exist, because mocapWorker and
  // coachWorker draw skeletons and genuinely need every frame.
  it('leaves the full reads pulling everything, for the workers that draw', async () => {
    const { calls, client } = fakeClient({ id: 'extraction-1' });

    await storeWith(client).getLatestPoseExtraction('clip-1');

    expect(calls).toEqual(['*']);
  });
});

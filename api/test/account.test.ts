import { describe, expect, it, vi } from 'vitest';
import type { SupabaseStore, QueueStore } from 'supabase-client';
import { buildServer } from '../src/server';

function makeStore(overrides: Partial<Record<keyof SupabaseStore, unknown>> = {}): SupabaseStore {
  return {
    deleteAllDataForUser: vi.fn().mockResolvedValue({ clipsDeleted: 0 }),
    ...overrides,
  } as unknown as SupabaseStore;
}

function makeQueue(): QueueStore {
  return { send: vi.fn(), read: vi.fn(), archive: vi.fn() } as unknown as QueueStore;
}

describe('POST /v1/me/delete-data', () => {
  it('deletes the caller\'s data and reports how many attempts were removed', async () => {
    const store = makeStore({ deleteAllDataForUser: vi.fn().mockResolvedValue({ clipsDeleted: 3 }) });
    const app = buildServer(store, makeQueue());
    const res = await app.inject({ method: 'POST', url: '/v1/me/delete-data' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ clipsDeleted: 3 });
  });

  it('maps a missing-owner store to 401, not a raw 500 - locally there is no auth boundary to have caught this first', async () => {
    const store = makeStore({
      deleteAllDataForUser: vi.fn().mockRejectedValue(new Error('deleteAllDataForUser requires an owner')),
    });
    const app = buildServer(store, makeQueue());
    const res = await app.inject({ method: 'POST', url: '/v1/me/delete-data' });
    expect(res.statusCode).toBe(401);
    expect(res.json()).toEqual({ error: 'Authentication required' });
  });

  it('does not swallow an unrelated failure as if it were an auth problem', async () => {
    const store = makeStore({ deleteAllDataForUser: vi.fn().mockRejectedValue(new Error('db down')) });
    const app = buildServer(store, makeQueue());
    const res = await app.inject({ method: 'POST', url: '/v1/me/delete-data' });
    expect(res.statusCode).toBe(500);
  });
});

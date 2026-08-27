import { describe, expect, it } from 'vitest';
import type { SupabaseStore, QueueStore } from 'supabase-client';
import { buildServer } from '../src/server';

// The `/content` route reads skill-registry off disk and never touches the
// store or queue - GET /v1/skills is the only route in this file's suite
// that would need real store behaviour, and neither test below hits it -
// so bare cast stubs are enough here, unlike attempts.test.ts's fuller
// fakes. buildServer's params default to real SupabaseStore/QueueStore
// instances that read env vars this test environment doesn't set, so both
// must be passed explicitly (same as every call in attempts.test.ts).
const store = {} as SupabaseStore;
const queue = {} as QueueStore;

describe('GET /v1/skills/:id/content', () => {
  it('serves the skill phase order and metric metadata the app needs to render', async () => {
    const app = buildServer(store, queue);
    const res = await app.inject({ method: 'GET', url: '/v1/skills/basketball-free-throw/content' });

    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.phaseOrder).toEqual(['setup', 'dip', 'release', 'followThrough']);
    expect(body.metrics.find((m: { name: string }) => m.name === 'followThroughHold')).toEqual({
      name: 'followThroughHold',
      label: 'Follow-through hold',
      unit: 's',
    });
  });

  it('serves golf, whose phases share nothing with basketball', async () => {
    const app = buildServer(store, queue);
    const res = await app.inject({ method: 'GET', url: '/v1/skills/golf-iron-swing/content' });

    expect(res.statusCode).toBe(200);
    expect(res.json().phaseOrder).toEqual(['address', 'top', 'impact', 'finish']);
  });
});

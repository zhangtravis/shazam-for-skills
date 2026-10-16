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

// ADR 0015 left the app running `analyzeAttempt` on-device with NO skill -
// pipeline's basketball-shaped PROTECTED_TEST_DEFAULT_* fallbacks - because
// this route served no skill definition to pass. That is what made the app
// unable to submit a golf attempt AS golf. `definition` is that payload.
describe('GET /v1/skills/:id/content - the on-device analysis definition', () => {
  it('serves the four fields analyzeAttempt takes, off the real skill file', async () => {
    const app = buildServer(store, queue);
    const res = await app.inject({ method: 'GET', url: '/v1/skills/basketball-free-throw/content' });

    const { definition } = res.json();
    expect(definition.frameSignals.map((s: { name: string }) => s.name)).toContain('wristY');
    // RESOLUTION order, not display order - `release` is detected first and
    // the others are found relative to it. Serving phaseOrder here instead
    // would silently change how phases are detected.
    expect(definition.phases.map((p: { name: string }) => p.name)).toEqual(['release', 'dip', 'setup', 'followThrough']);
    expect(definition.metrics.map((m: { name: string }) => m.name)).toContain('elbowAngle');
  });

  it('carries the full MetricDecl, not the trimmed display metadata alongside it', async () => {
    const app = buildServer(store, queue);
    const body = (await app.inject({ method: 'GET', url: '/v1/skills/basketball-free-throw/content' })).json();

    // `metrics` (display) and `definition.metrics` (measurement) are two
    // different shapes under two different keys on purpose - the app labels
    // rows from the first and measures with the second.
    expect(Object.keys(body.metrics[0]).sort()).toEqual(['label', 'name', 'unit']);
    const measured = body.definition.metrics.find((m: { name: string }) => m.name === 'elbowAngle');
    expect(Object.keys(measured).length).toBeGreaterThan(3);
    expect(measured.phase).toBeDefined();
  });

  // Installed apps run findUnsupportedSkillFeatures on `definition` and refuse
  // any metric key their pipeline predates. `directions` is coaching copy, so
  // it must never reach `definition` - or every tennis player on an older
  // build is told to update over words, not analysis.
  it('serves direction labels for display and keeps them out of the analysis definition', async () => {
    const app = buildServer(store, queue);
    const body = (await app.inject({ method: 'GET', url: '/v1/skills/tennis-forehand/content' })).json();
    const contact = body.metrics.find((m: { name: string }) => m.name === 'elbowAngleAtContact');
    expect(contact.directions).toEqual({ above: { label: 'Straighter arm' }, below: { label: 'More bent arm' } });
    // Display-only keys (`directions`) must never reach the definition, or an
    // installed app refuses the skill over a field it does not need.
    // `sampleRadiusSeconds` (2026-09-18) is different: it changes the
    // analysis, so it IS served, and a build that predates it is told to
    // update - as it already is by the tennis measurement names added the
    // same day.
    const PRE_DIRECTIONS_METRIC_KEYS = new Set(['name', 'label', 'unit', 'whyItMatters', 'phase', 'signal', 'visibility',
      'baselinePhase', 'measurableWhen', 'normalizeBy', 'holdFrom', 'holdDirection', 'sampleRadiusSeconds', 'tolerance']);
    for (const metric of body.definition.metrics) {
      for (const key of Object.keys(metric)) expect(PRE_DIRECTIONS_METRIC_KEYS, `definition key "${key}"`).toContain(key);
    }
  });

  // The gate has three behaviours (see analyzeAttempt.ts): no skill at all ->
  // the legacy 'wristYImage' default; armRaiseSignal set -> use it; skill
  // passed WITHOUT armRaiseSignal -> skip the gate entirely. Golf must land in
  // the third: it has no release phase, so "we didn't see your shooting arm
  // rise" is not a thing that can be true or false about a swing. Dropping
  // `validity` from this payload would put golf in the second-worst case.
  it("passes basketball's arm-raise gate through, and gives golf its phase-order gate instead of it", async () => {
    const app = buildServer(store, queue);
    const basketball = (await app.inject({ method: 'GET', url: '/v1/skills/basketball-free-throw/content' })).json();
    const golf = (await app.inject({ method: 'GET', url: '/v1/skills/golf-iron-swing/content' })).json();

    expect(basketball.definition.validity).toEqual({ armRaiseSignal: 'wristY' });
    // No arm-raise gate for golf, but the on-device analysis needs
    // orderedPhases to reject a clip that starts mid-swing (checkPhaseOrder).
    expect(golf.definition.validity).toEqual({ orderedPhases: ['address', 'top', 'impact', 'finish'] });
  });

  it("serves golf's own signals and phases, sharing nothing with basketball's", async () => {
    const app = buildServer(store, queue);
    const { definition } = (await app.inject({ method: 'GET', url: '/v1/skills/golf-iron-swing/content' })).json();

    expect(definition.phases.map((p: { name: string }) => p.name)).toEqual(['address', 'top', 'impact', 'finish']);
    expect(definition.frameSignals.map((s: { name: string }) => s.name)).toContain('handHeight');
    expect(definition.metrics.map((m: { name: string }) => m.name)).toContain('headSway');
  });
});

// A skill's reference data outlives its skill file: volleyball-spike was
// withdrawn from the first release on 2026-10-15 with its clips, band and
// extractions deliberately left in the database. `store.listSkills()` reads
// video_clips, so it still returns that id. Offering it to the app means a
// sport the user can pick and then a 404 from `/content` mid-flow.
describe('GET /v1/skills - only skills this build can serve', () => {
  const skillsIn = (ids: string[]) => ({ listSkills: async () => ids } as unknown as SupabaseStore);

  it('drops an id that has rows in the database but no skill file in this build', async () => {
    const app = buildServer(skillsIn(['basketball-free-throw', 'withdrawn-skill']), queue);
    const res = await app.inject({ method: 'GET', url: '/v1/skills' });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual(['basketball-free-throw']);
  });

  it('keeps every id that does have a skill file, in the order the store returned', async () => {
    const ids = ['golf-iron-swing', 'basketball-free-throw'];
    const app = buildServer(skillsIn(ids), queue);
    const res = await app.inject({ method: 'GET', url: '/v1/skills' });

    expect(res.json()).toEqual(ids);
  });

  it('every id it serves can be fetched from /content - the invariant the filter exists for', async () => {
    const app = buildServer(skillsIn(['basketball-free-throw', 'golf-iron-swing', 'withdrawn-skill']), queue);
    const listed: string[] = (await app.inject({ method: 'GET', url: '/v1/skills' })).json();

    for (const id of listed) {
      const res = await app.inject({ method: 'GET', url: `/v1/skills/${id}/content` });
      expect(res.statusCode, id).toBe(200);
    }
  });
});

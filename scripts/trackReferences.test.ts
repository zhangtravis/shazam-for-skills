import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { analyzeReferenceClip, stillSeekMs } from 'pipeline';
import { referenceRunReportPath, referenceTracksPath } from 'supabase-client';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import fixture from '../pipeline/test/fixtures/tracks-contract-v1.json';
import { EXIT_BANDS_NOT_READY, EXIT_FAILURE, EXIT_OK, applyRun, main, newRunId, parseArgs, trackRun } from './trackReferences';
import { InterruptGuard } from './trackReferencesProcess';
import type { RunReport } from './trackReferencesReport';

const ANALYSIS = {
  fps: 30, canonicalYawDegrees: 0, side: 'right', phases: { contact: 2 }, features: [],
  metrics: { elbowAngleAtContact: { phase: 'contact', value: 112.1 } }, lateralityConfident: true, lateralityMargin: { basis: 'single_limb' },
};
vi.mock('pipeline', async (original) => ({ ...await original<object>(), analyzeReferenceClip: vi.fn() }));
beforeEach(() => { vi.mocked(analyzeReferenceClip).mockReset().mockReturnValue(ANALYSIS as never); });

const SKILL = { id: 'tennis-forehand', tracking: { objects: [{ name: 'ball', prompt: 'tennis ball' }] }, laterality: {} } as never;
const RUN = 'run-1';
const runPath = (clipId: string) => referenceTracksPath('tennis-forehand', clipId, RUN);
const REPORT_PATH = referenceRunReportPath('tennis-forehand', RUN);
const ENV = { SUPABASE_URL: 'https://example.supabase.co', SUPABASE_SECRET_KEY: 'sb_secret_example' };

/** An in-memory project: two reference clips with on-device rows, a tracks
 * bucket, and a fake tracker that uploads to whatever path its signed URL names. */
function setup() {
  const clips = [
    { id: 'clip-a', storage_path: 'tennis-forehand/reference/a.mp4', label: 'fh-a' },
    { id: 'clip-b', storage_path: 'tennis-forehand/reference/b.mp4', label: 'fh-b' },
  ];
  const bucket = new Map<string, unknown>();
  const rows: Array<Record<string, unknown>> = [];
  const latest = new Map<string, Record<string, unknown>>(clips.map((clip) => [clip.id, {
    id: `ondevice-${clip.id}`, clip_id: clip.id, extraction_source: 'ios_ondevice', tracker_version: null, tracks_path: null,
    key_frames: { contact: 1 }, shooting_side: 'right', features: { elbowAngleAtContact: { phase: 'contact', value: 110 } },
  }]));
  const store = {
    getVideoClips: vi.fn(async () => clips),
    getLatestPoseExtractionSummariesForClips: vi.fn(async (ids: string[]) => new Map(ids.filter((id) => latest.has(id)).map((id) => [id, latest.get(id)!]))),
    getExtractionLastTimestampsMs: vi.fn(async (ids: string[]) => new Map(ids.map((id) => [id, 2600]))),
    createSignedUrl: vi.fn(async (_bucket: string, objectPath: string) => `https://x.supabase.co/sign/${objectPath}?token=SECRET`),
    createSignedUploadUrl: vi.fn(async (_bucket: string, objectPath: string) => `https://x.supabase.co/upload/${objectPath}?token=SECRET`),
    downloadTracks: vi.fn(async (objectPath: string) => {
      if (!bucket.has(objectPath)) throw new Error(`downloadTracks(tracks/${objectPath}): Object not found`);
      return structuredClone(bucket.get(objectPath));
    }),
    downloadObject: vi.fn(async (_bucket: string, objectPath: string) => {
      const bytes = bucket.get(objectPath);
      if (!(bytes instanceof Buffer)) throw new Error(`downloadObject(tracks/${objectPath}): Object not found`);
      return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
    }),
    uploadObject: vi.fn(async (_bucket: string, objectPath: string, body: Buffer, _contentType: string) => { bucket.set(objectPath, Buffer.from(body)); }),
    createPoseExtraction: vi.fn(async (input: Record<string, unknown>) => {
      const row = { id: `gpu-${rows.length + 1}`, clip_id: input.clipId, extraction_source: input.extractionSource, tracker_version: input.trackerVersion, tracks_path: input.tracksPath, key_frames: input.keyFrames };
      rows.push(input);
      latest.set(input.clipId as string, row);
      return row;
    }),
  };
  const runner = vi.fn(async (request: { clipId: string; tracksUploadUrl: string }) => {
    bucket.set(new URL(request.tracksUploadUrl).pathname.replace('/upload/', ''), structuredClone(fixture));
    return { report: { clipId: request.clipId, status: 'ok' as const, trackerVersion: fixture.trackerVersion, gpuSeconds: 50 }, wallSeconds: 55 };
  });
  const log: string[] = [];
  return { store, runner, bucket, rows, latest, clips, log, logger: (line = '') => { log.push(line); } };
}

const savedReport = (bucket: Map<string, unknown>): RunReport => JSON.parse(String(bucket.get(REPORT_PATH)));
async function dryRun(env = setup()) {
  const report = await trackRun(SKILL, env.clips as never, { store: env.store as never, runner: env.runner, runId: RUN, log: env.logger });
  return { ...env, report };
}

describe('tracking run (step 1 of 2)', () => {
  it('tracks each clip once, directly, and writes no database row', async () => {
    const { store, runner } = await dryRun();
    expect(runner).toHaveBeenCalledTimes(2);
    for (const [index, clipId] of ['clip-a', 'clip-b'].entries()) {
      expect(runner.mock.calls[index]![0]).toMatchObject({ clipId, callbackUrl: null, objects: [{ name: 'ball', prompt: 'tennis ball' }] });
      // No upsert option: the tracker's upload is the only write that path ever gets.
      expect(store.createSignedUploadUrl).toHaveBeenNthCalledWith(index + 1, 'tracks', runPath(clipId));
    }
    expect(store.createPoseExtraction).not.toHaveBeenCalled();
  });

  it('keeps the tracker\'s own upload as the run\'s tracks: nothing re-serialised, nothing deleted', async () => {
    const { store, bucket } = await dryRun();
    expect(bucket.get(runPath('clip-a'))).toEqual(fixture);
    // The only object this tool uploads is the report.
    expect(new Set(store.uploadObject.mock.calls.map((call) => call[1]))).toEqual(new Set([REPORT_PATH]));
    expect('deleteObject' in store).toBe(false);
  });

  it('saves the report beside the tracks after every clip, so a crash keeps every paid result reviewable', async () => {
    const { store, report, bucket } = await dryRun();
    expect(store.uploadObject).toHaveBeenCalledTimes(3);
    expect(JSON.parse(String(store.uploadObject.mock.calls[0]![2])).clips).toHaveLength(1);
    expect(store.uploadObject.mock.calls[0]![3]).toBe('application/json');
    expect(savedReport(bucket)).toEqual(report);
    expect(report.finishedAt).not.toBeNull();
  });

  it('records, per clip, what review needs and apply re-checks', async () => {
    const { report } = await dryRun();
    expect(report.clips[0]).toMatchObject({
      clipId: 'clip-a', label: 'fh-a', status: 'ok', tracksPath: runPath('clip-a'), trackerVersion: fixture.trackerVersion, gpuSeconds: 50,
      result: { phases: { contact: 2 }, side: 'right', lateralityConfident: true, metrics: ANALYSIS.metrics },
      changes: { phases: ['contact 1->2'], side: null, metrics: ['elbowAngleAtContact 110.00->112.10'] },
      previous: { extractionId: 'ondevice-clip-a', extractionSource: 'ios_ondevice' },
    });
  });

  it('analyses the tracks with their object tracks', async () => {
    await dryRun();
    expect(analyzeReferenceClip).toHaveBeenCalledWith(fixture.body, {}, SKILL, { objects: fixture.objects });
  });

  it('fails only the clip whose tracker call failed, with the reason it printed, and goes on', async () => {
    const env = setup();
    env.runner.mockRejectedValueOnce(new Error('error: tracking call failed (JobFailed)'));
    const { report } = await dryRun(env);
    expect(report.clips.map((clip) => clip.status)).toEqual(['failed', 'ok']);
    expect(report.clips[0]).toMatchObject({ label: 'fh-a', error: 'error: tracking call failed (JobFailed)' });
  });

  it('fails a clip whose stored tracks disagree with the version the call reported', async () => {
    const env = setup();
    env.runner.mockImplementationOnce(async (request) => {
      env.bucket.set(new URL(request.tracksUploadUrl).pathname.replace('/upload/', ''), { ...structuredClone(fixture), trackerVersion: '9.9.9' });
      return { report: { clipId: request.clipId, status: 'ok', trackerVersion: fixture.trackerVersion, gpuSeconds: 1 }, wallSeconds: 1 };
    });
    const { report } = await dryRun(env);
    expect(report.clips[0]).toMatchObject({ status: 'failed', error: expect.stringContaining('9.9.9'), gpuSeconds: 1 });
  });

  it('starts no further clip after an interrupt, and the report says so', async () => {
    const env = setup();
    const guard = { interrupted: false };
    env.runner.mockImplementationOnce(async () => { guard.interrupted = true; throw new Error('interrupted: error: interrupted (Terminated); the Modal call was cancelled'); });
    const report = await trackRun(SKILL, env.clips as never, { store: env.store as never, runner: env.runner, runId: RUN, guard, log: env.logger });
    expect(env.runner).toHaveBeenCalledTimes(1);
    expect(report.interrupted).toBe(true);
    expect(report.clips[1]).toMatchObject({ status: 'failed', error: 'not run: the run was interrupted' });
  });

  it('never puts a signed URL in the report or the log', async () => {
    const env = setup();
    env.runner.mockRejectedValueOnce(new Error('upload to https://x.supabase.co/upload/p?token=SECRET failed'));
    const { report, log } = await dryRun(env);
    expect(JSON.stringify(report) + log.join('\n')).not.toContain('SECRET');
  });
});

describe('main: spend guard and review', () => {
  const deps = (env: ReturnType<typeof setup>) => ({
    store: env.store as never, runner: env.runner, billing: async () => ({ meteredUsd: 0.16 }), log: env.logger,
    runId: RUN, guard: new InterruptGuard(new EventEmitter() as never, () => {}),
  });

  it('previews count, video seconds and A10 cost, then stops before any GPU call without --confirm-spend', async () => {
    const env = setup();
    expect(await main(['tennis-forehand'], ENV, deps(env))).toBe(0);
    expect(env.runner).not.toHaveBeenCalled();
    expect(env.store.createSignedUrl).not.toHaveBeenCalled();
    const out = env.log.join('\n');
    expect(out).toContain('2 clip(s)');
    expect(out).toContain('5.2 s of video');
    expect(out).toMatch(/estimate: +~\$/);
    expect(out).toContain('$0.16 metered');
    expect(out).toContain('PREVIEW ONLY');
  });

  it('reads clip lengths without downloading any landmarks', async () => {
    const env = setup();
    await main(['tennis-forehand'], ENV, deps(env));
    expect(env.store.getExtractionLastTimestampsMs).toHaveBeenCalledWith(['ondevice-clip-a', 'ondevice-clip-b']);
    expect('getLatestPoseExtractionsForSkill' in env.store).toBe(false);
  });

  it('with --confirm-spend tracks, prints the review and the apply command, and says to rebuild only when every clip succeeded', async () => {
    const env = setup();
    expect(await main(['tennis-forehand', '--confirm-spend'], ENV, deps(env))).toBe(0);
    const out = env.log.join('\n');
    expect(out).toContain(`Run ${RUN}`);
    expect(out).toContain('contact 1->2');
    expect(out).toContain('laterality confident');
    expect(out).toContain(`--apply --run ${RUN}`);
    expect(out).toContain(`tracks/${REPORT_PATH}`);
    expect(out).toContain('rebuild-band');
    expect(out).not.toContain('DO NOT');
  });

  it('on any failed clip says DO NOT rebuild bands, names the failed clips and exits non-zero', async () => {
    const env = setup();
    env.runner.mockRejectedValueOnce(new Error('error: tracking call failed (JobFailed)'));
    expect(await main(['tennis-forehand', '--confirm-spend'], ENV, deps(env))).toBe(1);
    const out = env.log.join('\n');
    expect(out).toMatch(/DO NOT rebuild bands.*fh-a/);
    expect(out).toContain('--only fh-a --confirm-spend');
    expect(out).not.toContain('rebuild-band --workspace');
  });

  it('--only tracks just the named clips', async () => {
    const env = setup();
    await main(['tennis-forehand', '--only', 'fh-b', '--confirm-spend'], ENV, deps(env));
    expect(env.runner).toHaveBeenCalledTimes(1);
    expect(env.runner.mock.calls[0]![0]).toMatchObject({ clipId: 'clip-b' });
  });

  it('after an --only run where every clip succeeded, defers the rebuild decision to apply', async () => {
    const env = setup();
    await main(['tennis-forehand', '--only', 'fh-b', '--confirm-spend'], ENV, deps(env));
    const out = env.log.join('\n');
    expect(out).not.toContain('then rebuild bands');
    expect(out).not.toContain('npm run rebuild-band');
    expect(out).toContain('apply decides whether bands are ready');
  });

  it('usage documents the exit codes', () => {
    expect(() => parseArgs([])).toThrow(/Exit codes: 0 .*1 .*2 /);
  });

  it('--only with a label that is not a reference clip fails before any GPU call', async () => {
    const env = setup();
    await expect(main(['tennis-forehand', '--only', 'fh-zzz', '--confirm-spend'], ENV, deps(env))).rejects.toThrow(/fh-zzz/);
    expect(env.runner).not.toHaveBeenCalled();
  });

  it('fails loudly without Supabase configuration', async () => {
    await expect(main(['tennis-forehand'], {})).rejects.toThrow('SUPABASE_URL, SUPABASE_SECRET_KEY');
  });
});

describe('apply (step 2 of 2)', () => {
  async function applied(env = setup(), only?: string[]) {
    await dryRun(env);
    env.runner.mockClear();
    const ok = await applyRun(SKILL, RUN, only, { store: env.store as never, log: env.logger });
    return { ...env, ok };
  }

  it('writes one gpu_server row per reviewed clip from exactly the stored tracks, with no GPU call', async () => {
    const { ok, rows, runner, store } = await applied();
    expect(ok).toBe(EXIT_OK);
    expect(runner).not.toHaveBeenCalled();
    expect(store.createSignedUploadUrl).toHaveBeenCalledTimes(2); // both from the tracking run
    expect(rows).toHaveLength(2);
    expect(rows[0]).toEqual({
      clipId: 'clip-a', fps: 30, canonicalYawDegrees: 0, shootingSide: 'right', keyFrames: { contact: 2 }, features: ANALYSIS.metrics,
      landmarks: fixture.body, extractionSource: 'gpu_server', tracksPath: runPath('clip-a'), trackerVersion: fixture.trackerVersion,
      gpuSeconds: 50, phaseSeekMs: { contact: stillSeekMs(fixture.body as never, 2) },
    });
  });

  it('refuses every clip, writing nothing, when a re-analysis differs from the reviewed report', async () => {
    const env = setup();
    await dryRun(env);
    // As if the analysis code changed between the review and the apply.
    vi.mocked(analyzeReferenceClip).mockReturnValue({ ...ANALYSIS, phases: { contact: 1 } } as never);
    expect(await applyRun(SKILL, RUN, undefined, { store: env.store as never, log: env.logger })).toBe(EXIT_FAILURE);
    expect(env.rows).toHaveLength(0);
    expect(env.log.join('\n')).toMatch(/fh-a: re-analysis differs from the reviewed report: phase contact 2->1/);
    expect(env.log.join('\n')).toContain('Nothing was written');
  });

  it('refuses to apply clips whose tracker versions differ', async () => {
    const env = setup();
    await dryRun(env);
    const report = savedReport(env.bucket);
    (report.clips[1] as { trackerVersion: string }).trackerVersion = '2.0.0';
    env.bucket.set(REPORT_PATH, Buffer.from(JSON.stringify(report)));
    expect(await applyRun(SKILL, RUN, undefined, { store: env.store as never, log: env.logger })).toBe(EXIT_FAILURE);
    expect(env.rows).toHaveLength(0);
    expect(env.log.join('\n')).toMatch(/tracker versions differ/);
  });

  it('never deletes a tracks object after an insert error, and still writes the next clip', async () => {
    const env = setup();
    env.store.createPoseExtraction.mockRejectedValueOnce(new Error('createPoseExtraction: insert failed'));
    const { ok, rows, bucket, log } = await applied(env);
    expect(ok).toBe(EXIT_FAILURE);
    expect(rows.map((row) => row.clipId)).toEqual(['clip-b']);
    expect(bucket.has(runPath('clip-a'))).toBe(true);
    expect(log.join('\n')).toMatch(/DO NOT rebuild bands[\s\S]*fh-a \(write failed/);
  });

  it('skips a clip this run already wrote, so re-running after a partial failure adds no duplicate', async () => {
    const env = setup();
    env.store.createPoseExtraction.mockRejectedValueOnce(new Error('insert failed'));
    await applied(env);
    expect(await applyRun(SKILL, RUN, undefined, { store: env.store as never, log: env.logger })).toBe(EXIT_OK);
    expect(env.rows.map((row) => row.clipId)).toEqual(['clip-b', 'clip-a']);
  });

  it('exits 2, not 0, when rows were written but the skill is not ready for a band rebuild', async () => {
    const { ok, log } = await applied(setup(), ['fh-b']);
    expect(ok).toBe(EXIT_BANDS_NOT_READY);
    expect(EXIT_BANDS_NOT_READY).toBe(2);
    expect(log.join('\n')).toContain('DO NOT rebuild bands');
  });

  it('main returns apply\'s exit code: 0 ready, 2 not ready, 1 refused', async () => {
    const mainDeps = (env: ReturnType<typeof setup>) => ({ store: env.store as never, log: env.logger });
    const ready = await dryRun();
    expect(await main(['tennis-forehand', '--apply', '--run', RUN], ENV, mainDeps(ready))).toBe(0);
    const subset = await dryRun();
    expect(await main(['tennis-forehand', '--apply', '--run', RUN, '--only', 'fh-b'], ENV, mainDeps(subset))).toBe(2);
    const refused = await dryRun();
    refused.bucket.set(runPath('clip-a'), { ...structuredClone(fixture), trackerVersion: 'other' });
    expect(await main(['tennis-forehand', '--apply', '--run', RUN], ENV, mainDeps(refused))).toBe(1);
  });

  it('does not call a clip ready when THIS run\'s write for it failed, even if an older row of the same tracker version exists', async () => {
    const env = setup();
    await dryRun(env);
    await applyRun(SKILL, RUN, undefined, { store: env.store as never, log: env.logger });
    await trackRun(SKILL, env.clips as never, { store: env.store as never, runner: env.runner, runId: 'run-2', log: env.logger });
    env.store.createPoseExtraction.mockRejectedValueOnce(new Error('insert failed'));
    env.log.length = 0;
    expect(await applyRun(SKILL, 'run-2', undefined, { store: env.store as never, log: env.logger })).toBe(EXIT_FAILURE);
    const out = env.log.join('\n');
    expect(out).toContain('WRITE FAILED');
    expect(out).toMatch(/DO NOT rebuild bands[\s\S]*fh-a \(write failed: insert failed\)/);
    expect(out).not.toContain('npm run rebuild-band');
  });

  it('says rebuild bands only once every reference clip has a gpu_server row from this tracker', async () => {
    const { log } = await applied();
    const out = log.join('\n');
    expect(out).toContain('npm run rebuild-band --workspace scripts -- tennis-forehand');
    expect(out).toContain('verify-reference-phases --workspace scripts -- --fail-on-drift');
    expect(out).not.toContain('DO NOT');
  });

  it('--only writes just the named clip, and the skill is then not ready for a band rebuild', async () => {
    const { rows, log } = await applied(setup(), ['fh-b']);
    expect(rows.map((row) => row.clipId)).toEqual(['clip-b']);
    expect(log.join('\n')).toMatch(/DO NOT rebuild bands[\s\S]*fh-a \(not re-tracked yet\)/);
  });

  it('refuses --only naming a clip that failed in the run', async () => {
    const env = setup();
    env.runner.mockRejectedValueOnce(new Error('error: boom'));
    await dryRun(env);
    await expect(applyRun(SKILL, RUN, ['fh-a'], { store: env.store as never, log: env.logger })).rejects.toThrow(/fh-a.*failed in run run-1/);
  });

  it('applies the clips that succeeded and names the one that failed in the run', async () => {
    const env = setup();
    env.runner.mockRejectedValueOnce(new Error('error: boom'));
    await dryRun(env);
    expect(await applyRun(SKILL, RUN, undefined, { store: env.store as never, log: env.logger })).toBe(EXIT_BANDS_NOT_READY);
    expect(env.rows.map((row) => row.clipId)).toEqual(['clip-b']);
    expect(env.log.join('\n')).toMatch(/DO NOT rebuild bands[\s\S]*fh-a \(failed in run run-1: error: boom\)/);
  });

  it('fails loudly for a run with no report', async () => {
    const env = setup();
    await expect(applyRun(SKILL, 'run-unknown', undefined, { store: env.store as never, log: env.logger })).rejects.toThrow(/No report for run run-unknown/);
  });
});

describe('command line', () => {
  it.each([
    [[], /Usage/],
    [['a', 'b'], /Usage/],
    [['tennis-forehand', '--bogus'], /unknown option --bogus/],
    [['tennis-forehand', '--apply'], /--apply needs --run/],
    [['tennis-forehand', '--run', 'r'], /--run is only for --apply/],
    [['tennis-forehand', '--apply', '--run', 'r', '--confirm-spend'], /--apply makes no GPU call/],
    [['tennis-forehand', '--only'], /--only needs/],
    [['tennis-forehand', '--only', ' , '], /--only needs/],
    [['tennis-forehand', '--only', '--confirm-spend'], /--only needs/],
    [['tennis-forehand', '--run'], /--run needs a run id/],
    [['tennis-forehand', '--apply', '--run', '--only', 'a'], /--run needs a run id/],
  ])('rejects %j', (argv, message) => {
    expect(() => parseArgs(argv as string[])).toThrow(message);
  });

  it('parses both steps', () => {
    expect(parseArgs(['tennis-forehand', '--only', 'a,b,a', '--confirm-spend'])).toEqual({ skillId: 'tennis-forehand', only: ['a', 'b'], confirmSpend: true, runId: undefined });
    expect(parseArgs(['tennis-forehand', '--apply', '--run', 'r1'])).toEqual({ skillId: 'tennis-forehand', only: undefined, confirmSpend: false, runId: 'r1' });
  });

  it('mints sortable run ids that are valid path segments', () => {
    const id = newRunId(new Date('2026-11-12T08:56:14.123Z'));
    expect(id).toMatch(/^20261112T085614Z-[0-9a-f]{8}$/);
    expect(() => referenceRunReportPath('tennis-forehand', id)).not.toThrow();
  });

  it('runs main when started the way `npm run track-references` starts it, so it cannot silently do nothing', () => {
    // tsx, as the npm script does; no arguments, so it fails on usage before touching any service.
    const scripts = path.dirname(new URL(import.meta.url).pathname);
    const result = spawnSync(path.join(scripts, '..', 'node_modules', '.bin', 'tsx'), ['trackReferences.ts'], { cwd: scripts, encoding: 'utf8', timeout: 60_000 });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('Usage: track-references');
  });
});

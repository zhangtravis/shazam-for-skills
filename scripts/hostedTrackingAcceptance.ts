/**
 * Live acceptance check for server tracking (the full-video path the app uses):
 * anonymous session, create attempt, signed video upload, submit-video, poll
 * until the GPU tracker's result has been analyzed and coached, then phase
 * frames and coaching.
 *
 * It MUTATES the target project: one anonymous account, one attempt, one clip
 * in storage, one GPU tracking job and one real coaching call. It cleans up
 * after itself, even when the run fails or times out: POST /v1/me/delete-data
 * first (the uploaded video, tracks and stills live in Storage, which account
 * deletion alone would orphan), asserting clipsDeleted === 1, then the account.
 *
 * The clip is never committed to the repo. Point at one on disk:
 *
 *   HOSTED_API_URL=https://<ref>.supabase.co/functions/v1/api \
 *   ACCEPTANCE_TRACKING_CLIP=/path/to/forehand.mov \
 *     npm run hosted-tracking-acceptance --workspace scripts
 *
 * (or pass `--clip /path/to/forehand.mov`). With no clip it prints SKIPPED,
 * naming the variable, and exits 2: a skipped check is not a passed one.
 *
 * Polling and verdict logic live in `driveTracking`, which takes the API as an
 * argument so scripts/test/hostedTrackingAcceptance.test.ts drives it with a
 * fake and never touches the hosted project.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { anonymousSession, callApi, check, deleteTestAccounts, isTerminalStatus, report, type Check } from './hostedAcceptance.js';

export const CLIP_ENV_VAR = 'ACCEPTANCE_TRACKING_CLIP';
export const SKIPPED_EXIT_CODE = 2;
const TRACKING_SKILL = 'tennis-forehand';
// The tracker can run for 15 minutes on a cold GPU and the API times an
// attempt out at 10, so 20 minutes covers a cold start plus a late success.
export const TRACKING_TIMEOUT_MS = 20 * 60_000;
// The app's own interval (app/lib/serverTracking.ts), so the progress samples
// this run sees are the ones a person would see.
export const TRACKING_POLL_INTERVAL_MS = 2_000;
// The signed upload is one PUT of up to ~50 MB (the bucket cap); ten minutes
// allows a slow uplink while still bounding a hung connection.
export const VIDEO_UPLOAD_TIMEOUT_MS = 10 * 60_000;

export interface TrackingAttemptView {
  attemptId: string;
  status: string | null;
  error: unknown;
  trackingProgress?: { stage?: string; fraction?: number } | null;
  extraction?: { phases?: Record<string, number> } | null;
  coachOutput?: { source?: string; overallFeedback?: unknown; perPhaseFeedback?: Record<string, unknown> } | null;
}
export interface TrackingPhaseFrames { side?: string; phases?: Record<string, { seekMs?: unknown }> }

/** The seam between the check and the hosted API. */
export interface TrackingApi {
  createAttempt(skill: string, extension: string): Promise<string>;
  uploadVideo(attemptId: string, bytes: Uint8Array, mimeType: string): Promise<void>;
  submitVideo(attemptId: string, skill: string): Promise<void>;
  getAttempt(attemptId: string): Promise<TrackingAttemptView>;
  getPhaseFrames(attemptId: string): Promise<TrackingPhaseFrames>;
}

export interface TrackingClock { now(): number; sleep(ms: number): Promise<void> }
export interface TimelineEntry { status: string; atMs: number }
export interface TrackingRun { checks: Check[]; timeline: TimelineEntry[]; totalMs: number; attemptId?: string; progress: number[] }

export function resolveClipPath(env: NodeJS.ProcessEnv, argv: string[]): string | null {
  const flagIndex = argv.indexOf('--clip');
  const fromFlag = flagIndex === -1 ? undefined : argv[flagIndex + 1];
  return fromFlag || env[CLIP_ENV_VAR] || null;
}

export function skippedMessage(): string {
  return `SKIPPED server tracking acceptance: ${CLIP_ENV_VAR} is not set (or pass --clip <path>). Nothing was checked.`;
}

export function mimeTypeFor(clipPath: string): { extension: string; mimeType: string } {
  const extension = path.extname(clipPath).slice(1).toLowerCase() || 'mov';
  return { extension, mimeType: extension === 'mov' ? 'video/quicktime' : 'video/mp4' };
}

/** "queued 0s -> tracking 4s -> complete 212s", for the printed timeline. */
export function formatTimeline(timeline: TimelineEntry[]): string {
  return timeline.map((entry) => `${entry.status} +${(entry.atMs / 1000).toFixed(1)}s`).join(' -> ');
}

/** Coaching counts only if it has words: an empty object is the shape of a
 * broken worker, not of a coached attempt. */
export function hasCoaching(coachOutput: TrackingAttemptView['coachOutput']): boolean {
  if (!coachOutput) return false;
  const overall = typeof coachOutput.overallFeedback === 'string' && coachOutput.overallFeedback.trim().length > 0;
  return overall || Object.keys(coachOutput.perPhaseFeedback ?? {}).length > 0;
}

/** The progress bar's samples are usable when there is at least one, each in
 * [0, 1], never going backwards. Returns why not, or null. */
export function progressProblem(samples: number[]): string | null {
  if (samples.length === 0) return 'no progress was reported while tracking';
  if (samples.some((fraction) => !Number.isFinite(fraction) || fraction < 0 || fraction > 1)) return `a fraction outside [0, 1]: ${samples.join(', ')}`;
  if (samples.some((fraction, i) => i > 0 && fraction < samples[i - 1]!)) return `progress went backwards: ${samples.join(', ')}`;
  return null;
}

/** Phases missing a finite, non-negative seekMs. Empty means the frames are usable. */
export function phasesWithoutSeek(expected: string[], frames: TrackingPhaseFrames): string[] {
  return expected.filter((phase) => {
    const seekMs = frames.phases?.[phase]?.seekMs;
    return typeof seekMs !== 'number' || !Number.isFinite(seekMs) || seekMs < 0;
  });
}

async function pollToTerminal(
  api: TrackingApi, attemptId: string, clock: TrackingClock, startedAt: number, timeline: TimelineEntry[],
  timeoutMs: number, intervalMs: number, progress: number[],
): Promise<TrackingAttemptView | null> {
  const deadline = startedAt + timeoutMs;
  for (;;) {
    const view = await api.getAttempt(attemptId);
    const status = view.status ?? 'none';
    if (timeline.at(-1)?.status !== status) timeline.push({ status, atMs: clock.now() - startedAt });
    const fraction = view.trackingProgress?.fraction;
    if (status === 'tracking' && typeof fraction === 'number') progress.push(fraction);
    // `complete` is the only success; coaching is written with it, so a
    // complete view without coaching is a failed assertion, not a wait.
    if (isTerminalStatus(view.status)) return view;
    if (clock.now() >= deadline) return null;
    await clock.sleep(intervalMs);
  }
}

/** Takes `checks` out of band like hostedAcceptance's `run`: a throw partway
 * still reports everything proven so far. */
export async function driveTracking(
  api: TrackingApi, clip: { bytes: Uint8Array; extension: string; mimeType: string }, clock: TrackingClock,
  options: { timeoutMs?: number; intervalMs?: number } = {},
): Promise<TrackingRun> {
  const timeoutMs = options.timeoutMs ?? TRACKING_TIMEOUT_MS;
  const intervalMs = options.intervalMs ?? TRACKING_POLL_INTERVAL_MS;
  const checks: Check[] = [];
  const timeline: TimelineEntry[] = [];
  const progress: number[] = [];
  const startedAt = clock.now();
  const finish = (attemptId?: string): TrackingRun => ({ checks, timeline, totalMs: clock.now() - startedAt, attemptId, progress });
  let attemptId: string | undefined;
  try {
    attemptId = await api.createAttempt(TRACKING_SKILL, clip.extension);
    checks.push(check('create attempt', true, attemptId));
    await api.uploadVideo(attemptId, clip.bytes, clip.mimeType);
    checks.push(check('upload video to signed URL', true, `${clip.bytes.byteLength} bytes`));
    await api.submitVideo(attemptId, TRACKING_SKILL);
    checks.push(check('submit-video accepted', true, 'tracking started'));
    timeline.push({ status: 'submitted', atMs: clock.now() - startedAt });

    const view = await pollToTerminal(api, attemptId, clock, startedAt, timeline, timeoutMs, intervalMs, progress);
    if (!view) {
      checks.push(check('attempt completes', false, `still "${timeline.at(-1)?.status}" after ${timeoutMs}ms`));
      return finish(attemptId);
    }
    checks.push(check('attempt completes', view.status === 'complete', `status ${view.status}${view.error ? ` error ${JSON.stringify(view.error)}` : ''}`));
    if (view.status !== 'complete') return finish(attemptId);
    const problem = progressProblem(progress);
    checks.push(check('the tracker reported progress while tracking', problem === null, problem ?? progress.map((f) => `${Math.round(f * 100)}%`).join(' -> ')));

    const expectedPhases = Object.keys(view.extraction?.phases ?? {});
    const frames = await api.getPhaseFrames(attemptId);
    const missing = phasesWithoutSeek(expectedPhases, frames);
    checks.push(check(
      'phase-frames has a seekMs for every phase',
      expectedPhases.length > 0 && missing.length === 0,
      expectedPhases.length === 0 ? 'the extraction has no phases' : missing.length ? `missing: ${missing.join(', ')}` : `${expectedPhases.length} phases`,
    ));
    checks.push(check('evaluation has coaching', hasCoaching(view.coachOutput), view.coachOutput ? 'coachOutput present' : 'coachOutput is null'));
    // `fallback` is canned text after a failed provider call; it looks like
    // success to the app, so assert the real source like hostedAcceptance.
    checks.push(check('coaching came from the real provider', view.coachOutput?.source === 'claude', `source ${view.coachOutput?.source ?? 'none'}`));
  } catch (error) {
    checks.push(check('run completed', false, error instanceof Error ? error.message : String(error)));
  }
  return finish(attemptId);
}

function hostedApi(baseUrl: string, token: string): TrackingApi {
  const expect2xx = async (label: string, call: Promise<{ status: number; body: unknown }>) => {
    const { status, body } = await call;
    if (status >= 300) throw new Error(`${label} -> ${status}: ${JSON.stringify(body).slice(0, 400)}`);
    return body;
  };
  return {
    async createAttempt(skill, extension) {
      const body = await expect2xx('create attempt', callApi(baseUrl, '/v1/attempts', { method: 'POST', token, body: JSON.stringify({ skill, extension }) }));
      return (body as { attemptId: string }).attemptId;
    },
    async uploadVideo(attemptId, bytes, mimeType) {
      const { uploadUrl } = await expect2xx('video-upload-url', callApi(baseUrl, `/v1/attempts/${attemptId}/video-upload-url`, { method: 'POST', token })) as { uploadUrl: string };
      const response = await fetch(uploadUrl, { method: 'PUT', body: new Uint8Array(bytes), headers: { 'content-type': mimeType }, signal: AbortSignal.timeout(VIDEO_UPLOAD_TIMEOUT_MS) });
      if (response.status >= 300) throw new Error(`video upload -> ${response.status}: ${(await response.text()).slice(0, 200)}`);
    },
    async submitVideo(attemptId, skill) {
      await expect2xx('submit-video', callApi(baseUrl, `/v1/attempts/${attemptId}/submit-video`, { method: 'POST', token, body: JSON.stringify({ skill }) }));
    },
    async getAttempt(attemptId) {
      return await expect2xx('poll attempt', callApi(baseUrl, `/v1/attempts/${attemptId}`, { token })) as TrackingAttemptView;
    },
    async getPhaseFrames(attemptId) {
      return await expect2xx('phase-frames', callApi(baseUrl, `/v1/attempts/${attemptId}/phase-frames`, { token })) as TrackingPhaseFrames;
    },
  };
}

export interface CleanupDeps {
  deleteData(): Promise<{ status: number; body: unknown }>;
  deleteAccount(): Promise<Check>;
}

/** Each step has its own try/catch so one failing cannot skip the other, and a
 * failure is recorded as a failed check rather than thrown. Data goes first:
 * after the account is gone the token no longer authorizes delete-my-data. */
export async function cleanUp(deps: CleanupDeps): Promise<Check[]> {
  const name = 'delete-my-data removes the run\'s one attempt';
  const checks: Check[] = [];
  try {
    const { status, body } = await deps.deleteData();
    const clipsDeleted = (body as { clipsDeleted?: number } | null)?.clipsDeleted;
    checks.push(check(name, status === 200 && clipsDeleted === 1, `${status} clipsDeleted=${clipsDeleted}`));
  } catch (error) {
    checks.push(check(name, false, error instanceof Error ? error.message : String(error)));
  }
  try {
    checks.push(await deps.deleteAccount());
  } catch (error) {
    checks.push(check('the test account is deleted', false, error instanceof Error ? error.message : String(error)));
  }
  return checks;
}

/** Cleanup runs whether `drive` resolves with failed checks or throws. */
export async function runThenCleanUp(drive: () => Promise<TrackingRun>, deps: CleanupDeps): Promise<Check[]> {
  let checks: Check[];
  try {
    checks = (await drive()).checks;
  } catch (error) {
    checks = [check('run completed', false, error instanceof Error ? error.message : String(error))];
  }
  return [...checks, ...(await cleanUp(deps))];
}

async function main(): Promise<void> {
  const clipPath = resolveClipPath(process.env, process.argv);
  if (!clipPath) {
    console.log(skippedMessage());
    process.exitCode = SKIPPED_EXIT_CODE;
    return;
  }
  const baseUrl = process.env.HOSTED_API_URL?.replace(/\/$/, '');
  if (!baseUrl) throw new Error('HOSTED_API_URL is not set - see hostedAcceptance.ts. It must name the project you intend to write to.');
  const bytes = new Uint8Array(await fs.readFile(clipPath));
  if (bytes.byteLength === 0) throw new Error(`${clipPath} is empty`);

  const session = await anonymousSession(baseUrl);
  const clock = { now: Date.now, sleep: (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)) };
  let run: TrackingRun | undefined;
  const checks = await runThenCleanUp(async () => (run = await driveTracking(hostedApi(baseUrl, session.access_token), { bytes, ...mimeTypeFor(clipPath) }, clock)), {
    deleteData: () => callApi(baseUrl, '/v1/me/delete-data', { method: 'POST', token: session.access_token }),
    deleteAccount: () => deleteTestAccounts([session]),
  });
  const { text, exitCode } = report(checks);
  if (run) {
    console.log(`timeline: ${formatTimeline(run.timeline)}`);
    console.log(`total: ${(run.totalMs / 1000).toFixed(1)}s`);
  }
  console.log(text);
  process.exitCode = exitCode;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => { console.error(error); process.exitCode = 1; });
}

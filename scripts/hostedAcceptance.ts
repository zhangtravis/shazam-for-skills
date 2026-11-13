/**
 * Live acceptance check for the deployed Supabase Edge Functions.
 *
 * docs/DEPLOYMENT.md § "Required hosted acceptance" lists what a rollout has
 * to prove before the phone is pointed at it. Local tests cannot prove any of
 * it: they run the Fastify app in-process against a local store, so they say
 * nothing about the hosted Edge Runtime, real Supabase Auth, real signed
 * upload URLs, or the real Anthropic call the worker makes.
 *
 * It exercises the hosted system exactly the way the app does - anonymous
 * session, create attempt, submit on-device landmarks, upload the returned
 * stills, poll until complete - plus the isolation and idempotency checks a
 * client would never make on itself.
 *
 * This MUTATES the target project: it creates two anonymous accounts and one
 * attempt per run, and spends one real Anthropic call. Point it only at a
 * project you intend to write to; the URL must be passed explicitly.
 *
 *   HOSTED_API_URL=https://<ref>.supabase.co/functions/v1/api \
 *     node --import tsx scripts/hostedAcceptance.ts
 *
 * The pure helpers below are unit-tested in scripts/test/hostedAcceptance.test.ts;
 * the run itself is the live proof and is deliberately not a vitest suite (see
 * rlsIsolation.test.ts for why live mutations stay out of the default run).
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import type { FrameLandmarks } from 'pipeline';
import { SupabaseStore, cleanFramePath, RENDERED_FRAMES_BUCKET } from 'supabase-client';

/** A denial is any of these: which one depends on whether the route checks the
 * token or the row first, and both are correct isolation. A 200 is a leak. */
const DENIAL_STATUSES = new Set([401, 403, 404]);

export interface Check {
  name: string;
  passed: boolean;
  detail: string;
}

export function denied(status: number): boolean {
  return DENIAL_STATUSES.has(status);
}

export function check(name: string, passed: boolean, detail: string): Check {
  return { name, passed, detail };
}

/** Formats the run's result. Returns the text and the exit code together so
 * the caller cannot report a pass while exiting non-zero, or vice versa. An
 * empty list exits non-zero: a run that proved nothing is not a passing run. */
export function report(checks: Check[]): { text: string; exitCode: number } {
  const failed = checks.filter((entry) => !entry.passed);
  const lines = checks.map((entry) => `${entry.passed ? 'PASS' : 'FAIL'} ${entry.name}: ${entry.detail}`);
  lines.push(`${checks.length - failed.length}/${checks.length} checks passed`);
  return { text: lines.join('\n'), exitCode: failed.length === 0 && checks.length > 0 ? 0 : 1 };
}

/** The app polls `GET /v1/attempts/:id` until the status is terminal. Encoded
 * here so a hung `analyzing` fails the run instead of looping forever. */
export function isTerminalStatus(status: string | null): boolean {
  return status === 'complete' || status === 'invalid' || status === 'error';
}

/** `GET /v1/attempts?skill=` replies with a bare array of attempt views. A
 * denial replies with an object, so a leak can never be read as "no rows". */
export function historyIds(body: unknown): string[] {
  if (!Array.isArray(body)) throw new Error(`history is not an array: ${JSON.stringify(body)}`);
  return body.map((entry) => (entry as { attemptId: string }).attemptId);
}

export interface SessionTokens { access_token: string; refresh_token: string }
interface SubmitResponse { status: string; extractionId?: string; validity?: unknown; stillUploadUrls?: Record<string, string> }
interface AttemptView { attemptId: string; status: string | null; error: unknown; coachOutput: { source?: string } | null }

// A 1x1 opaque PNG. The acceptance check cares that a signed upload URL is
// real and writable, not what the pixels are - rendering a true overlay still
// needs the phone's canvas, which is the part that stays device-verified.
const ONE_PIXEL_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);

const ACCEPTANCE_SKILL = 'basketball-free-throw';
const POLL_TIMEOUT_MS = 180_000;
const POLL_INTERVAL_MS = 3_000;

// A hung request must fail the check instead of blocking the run: cleanup
// (deleting the test account's data) only happens after the run returns.
export const API_REQUEST_TIMEOUT_MS = 60_000;

export async function callApi(
  baseUrl: string,
  routePath: string,
  init: RequestInit & { token?: string; timeoutMs?: number } = {},
): Promise<{ status: number; body: unknown }> {
  const { token, timeoutMs = API_REQUEST_TIMEOUT_MS, ...rest } = init;
  const headers: Record<string, string> = { ...(rest.headers as Record<string, string> | undefined) };
  if (token) headers.authorization = `Bearer ${token}`;
  if (rest.body !== undefined) headers['content-type'] = 'application/json';
  const response = await fetch(`${baseUrl}${routePath}`, { signal: AbortSignal.timeout(timeoutMs), ...rest, headers });
  const text = await response.text();
  let body: unknown = text;
  try { body = JSON.parse(text); } catch { /* a non-JSON body is itself the detail worth printing */ }
  return { status: response.status, body };
}

export async function anonymousSession(baseUrl: string): Promise<SessionTokens> {
  const { status, body } = await callApi(baseUrl, '/v1/auth/anonymous', { method: 'POST', body: '{}' });
  if (status !== 200) throw new Error(`anonymous session -> ${status}: ${JSON.stringify(body)}`);
  return body as SessionTokens;
}

async function loadLandmarks(): Promise<FrameLandmarks[]> {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const file = path.join(root, 'pipeline/test/fixtures/real-clip-free-throw-right.json');
  return JSON.parse(await fs.readFile(file, 'utf8')) as FrameLandmarks[];
}

async function uploadStills(urls: Record<string, string>): Promise<string> {
  const results = await Promise.all(
    Object.entries(urls).map(async ([phase, url]) => {
      const response = await fetch(url, {
        method: 'PUT',
        body: new Uint8Array(ONE_PIXEL_PNG),
        headers: { 'content-type': 'image/png' },
      });
      return { phase, status: response.status };
    }),
  );
  const bad = results.filter((entry) => entry.status >= 300);
  if (bad.length > 0) throw new Error(`still upload failed: ${JSON.stringify(bad)}`);
  return `${results.length} stills uploaded`;
}

export function comparisonImages(body: unknown): string[] {
  const data = body as { frames?: Record<string, unknown[]>; visibility?: Record<string, number[]>; cleanStillUrls?: Record<string, string | null> } | null;
  const phases = Object.keys(data?.frames ?? {});
  if (!phases.length) return [];
  if (phases.some(phase => !data?.cleanStillUrls?.[phase] || data.visibility?.[phase]?.length !== data.frames?.[phase]?.length)) return [];
  return phases.map(phase => data!.cleanStillUrls![phase]!);
}

async function checkComparisonMedia(baseUrl: string, attemptId: string, extractionId: string, token: string, intruder: string, checks: Check[]) {
  const path = `/v1/attempts/${attemptId}`;
  const upload = await callApi(baseUrl, `${path}/still-upload-urls?clean=1`, { method: 'POST', token });
  const urls = (upload.body as { cleanStillUploadUrls?: Record<string, string> }).cleanStillUploadUrls;
  if (upload.status !== 200 || !urls || !Object.keys(urls).length) throw new Error('clean still upload URLs unavailable');
  checks.push(check('clean companion uploads', true, await uploadStills(urls)));
  for (const route of [`${path}/frames?comparison=1`, `/v1/skills/${ACCEPTANCE_SKILL}/reference-frames?comparison=1`]) {
    const response = await callApi(baseUrl, route, { token });
    const images = comparisonImages(response.body);
    const readable = await Promise.all(images.map(async url => {
      const image = await fetch(url);
      return image.ok && (await image.arrayBuffer()).byteLength > 0;
    }));
    checks.push(check('clean comparison images and confidence: ' + route,
      response.status === 200 && images.length > 0 && readable.every(Boolean), `${images.length} readable phase images`));
  }
  const blocked = await callApi(baseUrl, `${path}/frames?comparison=1`, { token: intruder });
  checks.push(check('comparison media stays owner-scoped', denied(blocked.status), String(blocked.status)));
  return Object.keys(urls).map(phase => cleanFramePath(ACCEPTANCE_SKILL, extractionId, phase));
}

async function pollUntilTerminal(baseUrl: string, attemptId: string, token: string): Promise<AttemptView> {
  const deadline = Date.now() + POLL_TIMEOUT_MS;
  for (;;) {
    const { status, body } = await callApi(baseUrl, `/v1/attempts/${attemptId}`, { token });
    if (status !== 200) throw new Error(`poll -> ${status}: ${JSON.stringify(body)}`);
    const view = body as AttemptView;
    if (isTerminalStatus(view.status)) return view;
    if (Date.now() > deadline) throw new Error(`attempt ${attemptId} still "${view.status}" after ${POLL_TIMEOUT_MS}ms`);
    await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));
  }
}

/** Takes the checks array rather than returning one: a throw partway through
 * (a 500, a timeout) must still report everything already proven, or a live
 * failure tells you only where it stopped and nothing about what worked. */
async function run(baseUrl: string, checks: Check[]): Promise<void> {
  const health = await callApi(baseUrl, '/health');
  checks.push(check('health', health.status === 200, `GET /health -> ${health.status}`));

  // Unauthenticated attempt routes. The app never makes these calls; a
  // scraper would.
  const anonymousReads = await Promise.all([
    callApi(baseUrl, '/v1/attempts', { method: 'POST', body: JSON.stringify({ skill: ACCEPTANCE_SKILL }) }),
    callApi(baseUrl, `/v1/attempts?skill=${ACCEPTANCE_SKILL}`),
  ]);
  checks.push(check(
    'unauthenticated attempt routes denied',
    anonymousReads.every((entry) => denied(entry.status)),
    anonymousReads.map((entry) => entry.status).join(', '),
  ));

  const [owner, intruder] = await Promise.all([anonymousSession(baseUrl), anonymousSession(baseUrl)]);
  checks.push(check('two anonymous sessions issued', owner.access_token !== intruder.access_token, 'distinct access tokens'));

  const created = await callApi(baseUrl, '/v1/attempts', {
    method: 'POST',
    token: owner.access_token,
    body: JSON.stringify({ skill: ACCEPTANCE_SKILL, extension: 'mov' }),
  });
  if (created.status !== 201) throw new Error(`create attempt -> ${created.status}: ${JSON.stringify(created.body)}`);
  const attemptId = (created.body as { attemptId: string }).attemptId;
  checks.push(check('owner creates attempt', true, attemptId));

  const landmarks = await loadLandmarks();
  const submitted = await callApi(baseUrl, `/v1/attempts/${attemptId}/submit-extraction`, {
    method: 'POST',
    token: owner.access_token,
    body: JSON.stringify({ skill: ACCEPTANCE_SKILL, landmarks }),
  });
  const submission = submitted.body as SubmitResponse;
  checks.push(check(
    'submit real fixture extraction',
    submitted.status === 200 && submission.status === 'analyzing',
    `${submitted.status} ${submission.status}${submission.validity ? ` ${JSON.stringify(submission.validity)}` : ''}`,
  ));
  if (submission.status !== 'analyzing') return;

  // Every cross-account route, with a valid session that simply does not own
  // the row. These run before the stills upload so a leak is caught while the
  // attempt is still mid-flight, which is when the app is most exposed.
  const intruderAttempts = await Promise.all([
    callApi(baseUrl, `/v1/attempts/${attemptId}`, { token: intruder.access_token }),
    callApi(baseUrl, `/v1/attempts/${attemptId}/submit-extraction`, {
      method: 'POST',
      token: intruder.access_token,
      body: JSON.stringify({ skill: ACCEPTANCE_SKILL, landmarks: landmarks.slice(0, 2) }),
    }),
    callApi(baseUrl, `/v1/attempts/${attemptId}/still-upload-urls`, { method: 'POST', token: intruder.access_token }),
  ]);
  checks.push(check(
    "second session cannot read, submit or sign the owner's attempt",
    intruderAttempts.every((entry) => denied(entry.status)),
    intruderAttempts.map((entry) => entry.status).join(', '),
  ));

  checks.push(check('pass 1 stills uploaded to signed URLs', true, await uploadStills(submission.stillUploadUrls ?? {})));

  // Idempotency: the app retries this after a dropped connection. Hosted, the
  // route must return the stored extraction rather than re-analyzing.
  const resubmitted = await callApi(baseUrl, `/v1/attempts/${attemptId}/submit-extraction`, {
    method: 'POST',
    token: owner.access_token,
    body: JSON.stringify({ skill: ACCEPTANCE_SKILL, landmarks }),
  });
  const resubmission = resubmitted.body as SubmitResponse;
  checks.push(check(
    'repeat submission reuses one extraction',
    resubmitted.status === 200 && resubmission.extractionId === submission.extractionId,
    `${resubmission.extractionId === submission.extractionId ? 'same' : 'DIFFERENT'} extractionId`,
  ));

  const view = await pollUntilTerminal(baseUrl, attemptId, owner.access_token);
  checks.push(check('attempt completes', view.status === 'complete', `status ${view.status}${view.error ? ` error ${JSON.stringify(view.error)}` : ''}`));
  // `source: fallback` means the worker answered from canned text because the
  // real provider call failed. It looks like success to the app, so assert the
  // real one explicitly - docs/DEPLOYMENT.md requires it.
  checks.push(check(
    'coaching came from the real provider',
    view.coachOutput?.source === 'claude',
    `source ${view.coachOutput?.source ?? 'none'}`,
  ));

  const [ownerHistory, intruderHistory] = await Promise.all([
    callApi(baseUrl, `/v1/attempts?skill=${ACCEPTANCE_SKILL}`, { token: owner.access_token }),
    callApi(baseUrl, `/v1/attempts?skill=${ACCEPTANCE_SKILL}`, { token: intruder.access_token }),
  ]);
  // The route replies with a bare array of attempt views, not an envelope.
  const ownerIds = historyIds(ownerHistory.body);
  const intruderIds = historyIds(intruderHistory.body);
  checks.push(check(
    'history is scoped per account',
    ownerIds.includes(attemptId) && !intruderIds.includes(attemptId) && intruderIds.length === 0,
    `owner ${ownerIds.length} attempts, second session ${intruderIds.length}`,
  ));

  // Egress (2026-09-14): a signed URL's token changes on every signing, so
  // the app can only cache a still by path + version. Two reads of the same
  // unchanged attempt must agree on every still's version.
  const [firstRead, secondRead] = [
    await callApi(baseUrl, `/v1/attempts/${attemptId}`, { token: owner.access_token }),
    await callApi(baseUrl, `/v1/attempts/${attemptId}`, { token: owner.access_token }),
  ];
  const versionsOf = (body: unknown) => Object.entries((body as { stillUrls?: Record<string, string | null> }).stillUrls ?? {})
    .map(([phase, url]) => `${phase}=${url?.match(/#v=(\d+)$/)?.[1] ?? 'none'}`).sort().join(' ');
  const firstVersions = versionsOf(firstRead.body);
  checks.push(check(
    'still URLs carry a version that is stable across re-signing',
    firstRead.status === 200 && firstVersions.length > 0 && !firstVersions.includes('=none') && firstVersions === versionsOf(secondRead.body),
    firstVersions || 'no stills',
  ));

  const referenceFrames = await callApi(baseUrl, `/v1/skills/${ACCEPTANCE_SKILL}/reference-frames`, { token: owner.access_token });
  const referenceBytes = JSON.stringify(referenceFrames.body).length;
  checks.push(check(
    'reference frames are served without the full landmarks array',
    referenceFrames.status === 200 && Object.keys((referenceFrames.body as { frames?: object }).frames ?? {}).length > 0 && referenceBytes < 50_000,
    `${referenceFrames.status}, ${referenceBytes} bytes`,
  ));

  const cleanPaths = await checkComparisonMedia(baseUrl, attemptId, submission.extractionId!, owner.access_token, intruder.access_token, checks);

  // Delete-my-data (docs/PRIVACY.md), run last and against the owner
  // session's real attempt above - the strongest available proof it deletes
  // for real, not just that the route returns 200. The intruder session
  // (which owns nothing) proves the route itself needs no data to succeed.
  const intruderDelete = await callApi(baseUrl, '/v1/me/delete-data', { method: 'POST', token: intruder.access_token });
  checks.push(check(
    'delete-my-data succeeds with zero owned attempts',
    intruderDelete.status === 200 && (intruderDelete.body as { clipsDeleted?: number }).clipsDeleted === 0,
    `${intruderDelete.status} ${JSON.stringify(intruderDelete.body)}`,
  ));
  const ownerDelete = await callApi(baseUrl, '/v1/me/delete-data', { method: 'POST', token: owner.access_token });
  const deleteCount = (ownerDelete.body as { clipsDeleted?: number }).clipsDeleted;
  checks.push(check(
    'delete-my-data removes the owner\'s one attempt',
    ownerDelete.status === 200 && deleteCount === 1,
    `${ownerDelete.status} clipsDeleted=${deleteCount}`,
  ));
  const afterDelete = await callApi(baseUrl, `/v1/attempts/${attemptId}`, { token: owner.access_token });
  checks.push(check(
    'the deleted attempt is actually gone, not just unlisted',
    denied(afterDelete.status),
    `GET /v1/attempts/:id -> ${afterDelete.status}`,
  ));

  dotenv.config({ path: path.join(path.dirname(fileURLToPath(import.meta.url)), '.env') });
  const remainingClean = await new SupabaseStore('service').getStorageObjectVersions(RENDERED_FRAMES_BUCKET, cleanPaths);
  checks.push(check('delete-my-data removes clean companion files', remainingClean.size === 0, `${remainingClean.size} remaining`));

  // This run signed in twice against the live project. Left behind, those
  // accounts pile up as monthly-active users forever - a test that mutates
  // production cleans up after itself. Service-role, so it needs
  // scripts/.env; a missing key fails this check and nothing else.
  checks.push(await deleteTestAccounts([owner, intruder]));
}

export async function deleteTestAccounts(sessions: SessionTokens[]): Promise<Check> {
  try {
    // By path, not cwd: this script is also run from the repository root and
    // from a deploy worktree, and the service key lives in scripts/.env.
    dotenv.config({ path: path.join(path.dirname(fileURLToPath(import.meta.url)), '.env') });
    const store = new SupabaseStore('service');
    const ids = await Promise.all(sessions.map((session) => store.verifyAccessToken(session.access_token)));
    const deletable = ids.filter((id): id is string => !!id);
    await Promise.all(deletable.map((id) => store.deleteUserAccount(id)));
    return check(`the ${sessions.length === 1 ? 'test account is' : 'two test accounts are'} deleted, not left as monthly actives`, deletable.length === sessions.length, `${deletable.length}/${sessions.length} deleted`);
  } catch (error) {
    return check(`the ${sessions.length === 1 ? 'test account is' : 'two test accounts are'} deleted, not left as monthly actives`, false, error instanceof Error ? error.message : String(error));
  }
}

async function main(): Promise<void> {
  const baseUrl = process.env.HOSTED_API_URL?.replace(/\/$/, '');
  if (!baseUrl) throw new Error('HOSTED_API_URL is not set - see this file\'s doc comment. It must name the project you intend to write to.');
  const checks: Check[] = [];
  try {
    await run(baseUrl, checks);
  } catch (error) {
    checks.push(check('run completed', false, error instanceof Error ? error.message : String(error)));
  }
  const { text, exitCode } = report(checks);
  console.log(text);
  process.exitCode = exitCode;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => { console.error(error); process.exitCode = 1; });
}

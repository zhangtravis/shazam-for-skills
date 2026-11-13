import Constants from 'expo-constants';
import type { FrameLandmarks, Landmark, LateralityConfig, Phase, SkillDefinition, ToleranceProfile, ValidityResult } from 'pipeline';

import { AnonymousSessionManager, type SessionTokens } from './anonymousSession';
import { getAnonymousSessionStorage } from './sessionStorage';

// The app never talks to Supabase directly. api/ holds the Supabase keys and
// issues the anonymous session used for hosted requests; the app only sends
// that API-issued bearer token back to api/.
//
// Points at a LAN IP, not localhost: a physical phone and this laptop are
// two different devices on the same network, same pattern the old app used
// for its local extraction server. Find your laptop's IP with
// `ipconfig getifaddr en0` (Mac Wi-Fi), set EXPO_PUBLIC_API_URL in
// app/.env, restart the dev server (extra is read at config-eval time, a
// hot reload won't pick up a change). localhost only works from a
// simulator or `expo start --web` on this same machine.
function apiConfig(): { url: string; useAnonymousAuth: boolean } {
  const { apiUrl, apiAuth } = (Constants.expoConfig?.extra ?? {}) as { apiUrl?: string; apiAuth?: string };
  if (!apiUrl) {
    throw new Error('EXPO_PUBLIC_API_URL is not set - see app/lib/api.ts\'s own doc comment.');
  }
  const hostedSupabaseFunction = /^https:\/\/[^/]+\.supabase\.co\/functions\/v1\/api\/?$/i.test(apiUrl);
  return { url: apiUrl.replace(/\/$/, ''), useAnonymousAuth: apiAuth === 'anonymous' || (!apiAuth && hostedSupabaseFunction) };
}

/**
 * Every request gets one, because a `fetch` with no timeout does not fail -
 * it hangs, and a hung request is indistinguishable from slow work to the
 * screen waiting on it. Observed exactly once already: `api` answered
 * submit-extraction with a 413 while the app was still streaming the body,
 * the response never surfaced, and the record screen sat on "Uploading… 0%"
 * indefinitely with the real cause visible only in the server log.
 *
 * Generous on purpose - the landmark POST it most protects is several MB
 * over a laptop's Wi-Fi, so this is the "something is wrong" boundary, not a
 * latency budget.
 */
const REQUEST_TIMEOUT_MS = 120_000;
const AUTH_TIMEOUT_MS = 15_000;

/**
 * Distinguishes "this is worth trying again" from "this will fail the same
 * way every time" - the two errors `request()` can throw look identical
 * (both are plain `Error`s with a message) unless something tags which is
 * which. A 4xx (bad skill id, expired signed URL) means the request itself
 * is wrong and a second attempt wastes a network round trip on an answer
 * that cannot change; a timeout, a 5xx, or a network failure below the HTTP
 * layer (no connectivity, DNS, TLS) are exactly the transient blips a phone
 * on real mobile networks hits constantly, and Snapchat-smooth means the
 * user never sees those as a hard failure at all.
 *
 * A plain `.retryable` property, not `instanceof` alone, is what `withRetry`
 * actually checks below - `upload.ts` tags a plain `Error` with the same
 * property rather than importing this class, so the two modules share one
 * retry policy without `app/lib/upload.ts` needing to know this class exists.
 */
class RequestFailure extends Error {
  constructor(message: string, readonly retryable: boolean, readonly httpStatus?: number) {
    super(message);
  }
}

function isRetryable(err: unknown): boolean {
  const tagged = (err as { retryable?: unknown } | null)?.retryable;
  return typeof tagged === 'boolean' ? tagged : true;
}

/** 500ms, 1500ms - short enough that two retries add well under the time a
 * human notices as "hanging", long enough to clear a momentary Wi-Fi/cell
 * handoff blip rather than hammering a server that is still down. */
const RETRY_DELAYS_MS = [500, 1_500];

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Wraps any single-attempt request function with retry-on-transient-failure.
 * Generic over the underlying call so both `request()` (JSON API calls) and
 * `uploadFile()` (binary still uploads) share one retry policy instead of
 * two hand-rolled copies that could drift. */
export async function withRetry<T>(attempt: () => Promise<T>): Promise<T> {
  for (let i = 0; ; i++) {
    try {
      return await attempt();
    } catch (err) {
      if (!isRetryable(err) || i >= RETRY_DELAYS_MS.length) throw err;
      await sleep(RETRY_DELAYS_MS[i]);
    }
  }
}

let sessionManager: AnonymousSessionManager | null = null;

function getSessionManager(baseUrl: string): AnonymousSessionManager {
  if (!sessionManager) {
    sessionManager = new AnonymousSessionManager({
      storage: getAnonymousSessionStorage(),
      create: () => fetchSession(baseUrl, '/v1/auth/anonymous', {}),
      refresh: (refreshToken) => fetchSession(baseUrl, '/v1/auth/refresh', { refresh_token: refreshToken }),
    });
  }
  return sessionManager;
}

/** NOT independently retried - `requestOnce` calls `manager.getAccessToken()`
 * on every attempt, and `requestOnce` is itself wrapped in `withRetry` by
 * `request()` below. Wrapping `create`/`refresh` in their own `withRetry`
 * too would nest two retry loops: a stalled auth backend would then take a
 * stalled-request attempt up to (outer attempts) x (inner attempts) real
 * tries - up to 9, not 3 - before finally failing. One retry loop, at the
 * outer level, is enough: a fresh call to `getAccessToken()` on the next
 * outer attempt already gets a fresh `fetchSession` call with its own
 * controller/timeout. */
async function fetchSession(baseUrl: string, path: string, body: object): Promise<SessionTokens> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), AUTH_TIMEOUT_MS);
  try {
    const response = await fetch(`${baseUrl}${path}`, {
      method: 'POST',
      body: JSON.stringify(body),
      headers: { 'Content-Type': 'application/json' },
      signal: controller.signal,
    });
    if (!response.ok) {
      const responseBody = await response.text().catch(() => '');
      // 429 here is Supabase Auth's sign-in rate limit, not our per-hour
      // attempt quota (that one comes back from a different route and must
      // NOT be retried): anonymous sessions are minted by the edge function,
      // so every install shares its address as far as that limit is
      // concerned. Retrying rides out a short window; a long one still
      // surfaces, and the app says what happened (app/lib/processingError.ts).
      throw new RequestFailure(`POST ${path} -> ${response.status}: ${responseBody}`, response.status >= 500 || response.status === 429);
    }
    const value = await response.json() as { access_token?: string; refresh_token?: string; expires_at?: number };
    return {
      accessToken: value.access_token ?? '',
      refreshToken: value.refresh_token ?? '',
      expiresAt: value.expires_at ?? Number.NaN,
    };
  } catch (error) {
    if (error instanceof RequestFailure) throw error;
    if (controller.signal.aborted) throw new RequestFailure(`POST ${path} timed out after ${AUTH_TIMEOUT_MS}ms`, true);
    // A bare fetch() rejection below the HTTP layer (no connectivity, DNS,
    // TLS) - exactly the shape of failure a phone on a real network hits
    // constantly and recovers from a second later.
    throw new RequestFailure(String(error instanceof Error ? error.message : error), true);
  } finally {
    clearTimeout(timeout);
  }
}

async function requestOnce<T>(path: string, init?: RequestInit): Promise<T> {
  // AbortController + setTimeout rather than `AbortSignal.timeout()`: Hermes
  // ships the controller, not the static helper.
  const controller = new AbortController();
  let callerAborted = false;
  const abortFromCaller = () => { callerAborted = true; controller.abort(); };
  init?.signal?.addEventListener('abort', abortFromCaller, { once: true });
  if (init?.signal?.aborted) abortFromCaller();
  const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    // Content-Type only when there's actually a body - confirmed live: a
    // body-less POST (submitAttempt) with this header set unconditionally
    // hit Fastify's default JSON body parser, which rejects
    // Content-Type: application/json paired with an empty body
    // (FST_ERR_CTP_EMPTY_JSON_BODY) before the route handler - which never
    // reads req.body for this call - ever runs.
    const config = apiConfig();
    const manager = config.useAnonymousAuth ? getSessionManager(config.url) : null;
    const accessToken = await manager?.getAccessToken();
    let res = await fetchWithToken(config.url, path, init, controller.signal, accessToken);
    if (res.status === 401 && manager && accessToken) {
      const refreshedToken = await manager.refreshAfterUnauthorized(accessToken);
      res = await fetchWithToken(config.url, path, init, controller.signal, refreshedToken);
    }
    if (!res.ok) {
      const body = await res.text().catch(() => '');
      throw new RequestFailure(`${init?.method ?? 'GET'} ${path} -> ${res.status}: ${body}`, res.status >= 500, res.status);
    }
    return (await res.json()) as T;
  } catch (err) {
    if (err instanceof RequestFailure) throw err;
    // A caller-initiated cancellation is intentional, never a failure to
    // retry - it must propagate as itself, not get relabelled as a timeout
    // or silently retried into a request the caller already gave up on.
    if (callerAborted) throw err;
    // An abort surfaces as a bare "Aborted" DOMException, which says nothing
    // about which call stalled - rethrow it as the thing that actually
    // happened, since this string is what reaches console.error. OUR OWN
    // timeout firing is exactly the "slow network, try again" case.
    if (controller.signal.aborted) {
      throw new RequestFailure(`${init?.method ?? 'GET'} ${path} timed out after ${REQUEST_TIMEOUT_MS}ms`, true);
    }
    // A bare fetch() rejection below the HTTP layer (no connectivity, DNS,
    // TLS mid-handshake) - not classified above because it never reached an
    // HTTP response at all. Exactly the shape of blip a phone on a real
    // network recovers from a second later, so `withRetry`'s default
    // (retryable unless told otherwise) already does the right thing here;
    // wrapped explicitly anyway so every path out of this function carries
    // the same typed signal instead of leaving one case to an implicit default.
    throw new RequestFailure(String(err instanceof Error ? err.message : err), true);
  } finally {
    clearTimeout(timeout);
    init?.signal?.removeEventListener('abort', abortFromCaller);
  }
}

function request<T>(path: string, init?: RequestInit): Promise<T> {
  return withRetry(() => requestOnce<T>(path, init));
}

function fetchWithToken(
  baseUrl: string,
  path: string,
  init: RequestInit | undefined,
  signal: AbortSignal,
  accessToken: string | undefined,
): Promise<Response> {
  return fetch(`${baseUrl}${path}`, {
    ...init,
    signal,
    headers: {
      ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
      ...init?.headers,
      ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
    },
  });
}

export type ProcessingStatus = 'pending' | 'tracking' | 'processing' | 'analyzing' | 'complete' | 'invalid' | 'error';

export interface ExtractionSummary {
  id: string;
  fps: number | null;
  side: string | null;
  phases: Record<string, number>;
  metrics: Record<string, { phase: string; value: number }>;
  canonicalYawDegrees: number | null;
}

export interface MetricDiff {
  phase: string;
  userValue: number;
  referenceMean: number;
  referenceRange: [number, number];
  deltaFromMean: number;
  inBand: boolean;
}

/** Mirrors coach/src/types.ts's Severity. Declared here rather than imported
 * because `app/` must not depend on `coach` - same reason PhaseFeedback and
 * MetricDiff are re-declared in this file. */
export type Severity = 'good' | 'minor' | 'major';

export interface PhaseFeedback {
  severity: Severity;
  headline: string;
  observation: string;
  whyItMatters: string | null;
  correction: string | null;
  /** The clean-phase pair - what to repeat and what moves next. Absent on any
   * coach_output row written before these existed; treat missing exactly like
   * null. Never populated together with whyItMatters/correction: a phase is
   * either clean or flawed, and the coach nulls the other pair either way. */
  keepDoing?: string | null;
  workOnNext?: string | null;
  priorityJoint: string | null;
  /** At most 8 words: the one thing to feel on the next rep in this phase
   * (the correction, compressed; or workOnNext on a clean phase). Null when
   * over budget or nothing to cue. Absent on rows written before 2026-09-19;
   * the app derives one from correction/workOnNext then. */
  cue?: string | null;
  /** LEGACY, read-only - see coach/src/types.ts. Rendered only when
   * `observation` is absent. */
  feedback?: string;
}

export interface CoachOutput {
  source: 'claude' | 'fallback' | 'stub';
  perPhaseFeedback: Partial<Record<string, PhaseFeedback>>;
  overallFeedback: string;
  drillNames: string[];
  /** Absent on any coach_output row written before this field existed -
   * treat missing exactly like null, never as a rendering error. */
  drillRationale?: string | null;
  progressNote: string | null;
}

export interface StillUrls {
  setup: string | null;
  dip: string | null;
  release: string | null;
  followThrough: string | null;
}

export interface ReferenceMedia {
  stillUrls: StillUrls | null;
}

/** The GPU tracker's latest report while an attempt is `tracking`. */
export interface TrackingProgress {
  stage: string;
  /** How far through the whole tracking job, 0 to 1. */
  fraction: number;
}

export interface AttemptView {
  attemptId: string;
  skill: string;
  status: ProcessingStatus | null;
  error: unknown | null;
  /** Null until the tracker's first report, and outside `tracking`. Absent
   * from an API deployed before progress reporting. */
  trackingProgress?: TrackingProgress | null;
  createdAt: string;
  extraction: ExtractionSummary | null;
  diffs: Record<string, MetricDiff> | null;
  coachOutput: CoachOutput | null;
  stillUrls: StillUrls | null;
  reference: ReferenceMedia | null;
}

export interface DrillContent {
  name: string;
  why: string;
  how: string;
  fixes: string[];
}

export interface SkillContent {
  id: string;
  name: string;
  instructions: string[];
  drillCatalog: DrillContent[];
  /** ADR 0015: the app runs `analyzeAttempt` on-device now, which needs
   * this locally - see app/lib/onDeviceExtraction.ts. */
  laterality: LateralityConfig;
  /** The app renders phases in this order and labels metrics from this
   * table. Previously both were hardcoded basketball literals in
   * app/lib/metricInfo.ts, a hand-synced duplicate of coach's own table -
   * so a newly ingested skill rendered nothing. */
  phaseOrder: string[];
  metrics: Array<{ name: string; label: string; unit: 'deg' | 's' | 'ratio'; directions?: { above: { label: string }; below: { label: string } } }>;
  /** What `analyzeOnDevice` MEASURES with - exactly `analyzeAttempt`'s fourth
   * parameter. Distinct from `metrics` above, which is display metadata
   * (label/unit) for rendering a diff row; these are the full `MetricDecl`s.
   *
   * Without this the app called `analyzeAttempt(…, undefined)`, which falls
   * back to pipeline's basketball-shaped PROTECTED_TEST_DEFAULT_* arrays - so
   * a golf swing was measured as a free throw. `validity` rides along because
   * its ABSENCE is meaningful: a skill that declares no `armRaiseSignal`
   * skips the arm-raise gate entirely, which is what golf needs. */
  definition: Pick<SkillDefinition, 'frameSignals' | 'phases' | 'metrics' | 'validity'>;
}

/** The `metrics` field is `pipeline`'s own `ToleranceProfile` - same shape
 * `analyzeAttempt` expects as its second argument, unchanged across the
 * network boundary. */
export interface ReferenceBand {
  id: string;
  skill: string;
  metrics: ToleranceProfile;
}

export function listSkills(): Promise<string[]> {
  return request('/v1/skills');
}

/** What movement the clip shows, decided from a few of its own frames.
 *
 * `skill` set means the app can analyse straight away. `skill` null means
 * ASK - `choices` is what to offer, which for tennis is the two strokes the
 * classifier deliberately does not choose between (coach/src/classify.ts).
 * A failure here is never fatal: the caller asks instead. */
export interface ClipClassification {
  skill: string | null;
  choices: string[];
  movement: string;
  confidence: 'high' | 'medium' | 'low';
}

export function classifyClip(images: string[]): Promise<ClipClassification> {
  return request('/v1/clip-classification', { method: 'POST', body: JSON.stringify({ images }) });
}

export function getSkillContent(skill: string): Promise<SkillContent> {
  return request(`/v1/skills/${encodeURIComponent(skill)}/content`);
}

export function getReferenceBand(skill: string): Promise<ReferenceBand> {
  return request(`/v1/reference-band?skill=${encodeURIComponent(skill)}`);
}

/** The extension names the real uploaded video's storage object. */
export async function createAttempt(skill: string, extension: string): Promise<{ attemptId: string }> {
  return request('/v1/attempts', { method: 'POST', body: JSON.stringify({ skill, extension }) });
}

/** A FRESH set of signed upload URLs for the flaw-callout pass. Separate
 * from submit-extraction's set because a Supabase signed upload token is
 * single-use, and pass 2 runs ~15s later, after coaching (issue #44). */
export async function getStillUploadUrls(attemptId: string, clean = false): Promise<{ stillUploadUrls: Record<Phase, string>; cleanStillUploadUrls?: Record<Phase, string> }> {
  return request(`/v1/attempts/${attemptId}/still-upload-urls${clean ? '?clean=1' : ''}`, { method: 'POST' });
}

/** ADR 0015: submits the landmarks the app already extracted on-device. The
 * server re-derives the diff itself from these raw landmarks rather than
 * trusting anything the app computed locally - see
 * api/src/routes/attempts.ts's own doc comment on that route. On a valid
 * attempt, also mints one signed upload URL per phase (`stillUploadUrls`) -
 * see app/lib/onDeviceExtraction.ts's `extractPhaseStills` for what the app
 * uploads to them. */
export async function submitOnDeviceExtraction(
  attemptId: string,
  skill: string,
  landmarks: FrameLandmarks[],
): Promise<{ status: string; extractionId?: string; validity?: ValidityResult; stillUploadUrls?: Record<Phase, string> }> {
  return request(`/v1/attempts/${attemptId}/submit-extraction`, {
    method: 'POST',
    body: JSON.stringify({ skill, landmarks }),
  });
}

export function getAttempt(attemptId: string): Promise<AttemptView> {
  return request(`/v1/attempts/${attemptId}`);
}

export function listAttempts(skill: string, limit = 50): Promise<AttemptView[]> {
  return request(`/v1/attempts?skill=${encodeURIComponent(skill)}&limit=${limit}`);
}

export interface ReferenceFrames {
  side: string;
  frames: Record<string, Array<[number, number]>>;
  visibility?: Record<string, number[]>;
  cleanStillUrls?: Record<string, string | null>;
}

// One skill's reference frames are identical for every attempt of that skill
// share a short cache. Clean-image URLs are signed, so new mounts refresh
// after five minutes rather than reusing expired URLs for the app lifetime.
const FRAME_CACHE_TTL_MS = 5 * 60 * 1000;
const frameCacheExpiry = new Map<string, number>();

const referenceFrameCache = new Map<string, Promise<ReferenceFrames | null>>();

/** Null rather than throwing: the reference ring is an enhancement to a card
 * that must still render without it. A skill with no reference extraction
 * 404s here and the phase block simply shows no ring on the reference side. */
export function getReferenceFrames(skill: string): Promise<ReferenceFrames | null> {
  if ((frameCacheExpiry.get(`ref:${skill}`) ?? 0) < Date.now()) referenceFrameCache.delete(skill);
  const cached = referenceFrameCache.get(skill);
  if (cached) return cached;
  const pending = request<ReferenceFrames>(`/v1/skills/${encodeURIComponent(skill)}/reference-frames?comparison=1`)
    .catch((err) => {
      console.warn(`[api] could not load reference frames for ${skill}:`, err);
      // Dropped from the cache so a transient failure is retried on the next
      // mount rather than remembered as "this skill has none" for the session.
      referenceFrameCache.delete(skill);
      return null;
    });
  frameCacheExpiry.set(`ref:${skill}`, Date.now() + FRAME_CACHE_TTL_MS);
  referenceFrameCache.set(skill, pending);
  return pending;
}

/** Test seam: clear both frame caches and signed-URL expiration times. */
export function clearReferenceFrameCache(): void {
  frameCacheExpiry.clear();
  referenceFrameCache.clear();
  attemptFrameCache.clear();
}

// An attempt's key frames never change once extraction has landed, so one
// fetch within the signed-URL cache interval. Keyed by attempt id; history cards and the
// review modal for the same attempt share it.
const attemptFrameCache = new Map<string, Promise<ReferenceFrames | null>>();

/** The athlete's OWN key-frame landmarks - same shape as the reference's, so
 * the results card frames both stills of a pair around the body at the same
 * scale (lib/bodyFrame.ts). Null rather than throwing, like
 * getReferenceFrames: without them the stills show whole, as they always did. */
export function getAttemptFrames(attemptId: string): Promise<ReferenceFrames | null> {
  if ((frameCacheExpiry.get(`attempt:${attemptId}`) ?? 0) < Date.now()) attemptFrameCache.delete(attemptId);
  const cached = attemptFrameCache.get(attemptId);
  if (cached) return cached;
  const pending = request<ReferenceFrames>(`/v1/attempts/${encodeURIComponent(attemptId)}/frames?comparison=1`)
    .catch((err) => {
      console.warn(`[api] could not load attempt frames for ${attemptId}:`, err);
      attemptFrameCache.delete(attemptId);
      return null;
    });
  frameCacheExpiry.set(`attempt:${attemptId}`, Date.now() + FRAME_CACHE_TTL_MS);
  attemptFrameCache.set(attemptId, pending);
  return pending;
}

export interface PhaseFrames {
  side: string;
  phases: Record<string, { frameIdx: number; seekMs: number; image: Landmark[] | null }>;
}

export function getVideoUploadUrl(attemptId: string): Promise<{ uploadUrl: string }> {
  return request(`/v1/attempts/${attemptId}/video-upload-url`, { method: 'POST' });
}

export function submitVideo(attemptId: string, skill: string): Promise<{ status: string }> {
  return request(`/v1/attempts/${attemptId}/submit-video`, { method: 'POST', body: JSON.stringify({ skill }) });
}

export function getPhaseFrames(attemptId: string): Promise<PhaseFrames> {
  return request(`/v1/attempts/${attemptId}/phase-frames`);
}

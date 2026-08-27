import Constants from 'expo-constants';
import type { FrameLandmarks, LateralityConfig, Phase, ToleranceProfile, ValidityResult } from 'pipeline';

// The app never talks to Supabase directly - no anon key, no RLS to reason
// about (auth doesn't exist yet - see docs/decisions/0010-*.md). api/ holds
// the service key server-side and is the only thing with real access.
//
// Points at a LAN IP, not localhost: a physical phone and this laptop are
// two different devices on the same network, same pattern the old app used
// for its local extraction server. Find your laptop's IP with
// `ipconfig getifaddr en0` (Mac Wi-Fi), set EXPO_PUBLIC_API_URL in
// app/.env, restart the dev server (extra is read at config-eval time, a
// hot reload won't pick up a change). localhost only works from a
// simulator or `expo start --web` on this same machine.
function apiUrl(): string {
  const { apiUrl } = (Constants.expoConfig?.extra ?? {}) as { apiUrl?: string };
  if (!apiUrl) {
    throw new Error('EXPO_PUBLIC_API_URL is not set - see app/lib/api.ts\'s own doc comment.');
  }
  return apiUrl;
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  // Content-Type only when there's actually a body - confirmed live: a
  // body-less POST (submitAttempt) with this header set unconditionally
  // hit Fastify's default JSON body parser, which rejects
  // Content-Type: application/json paired with an empty body
  // (FST_ERR_CTP_EMPTY_JSON_BODY) before the route handler - which never
  // reads req.body for this call - ever runs.
  const res = await fetch(`${apiUrl()}${path}`, {
    ...init,
    headers: { ...(init?.body ? { 'Content-Type': 'application/json' } : {}), ...init?.headers },
  });
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(`${init?.method ?? 'GET'} ${path} -> ${res.status}: ${body}`);
  }
  return res.json() as Promise<T>;
}

export type ProcessingStatus = 'pending' | 'processing' | 'analyzing' | 'complete' | 'invalid' | 'error';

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

export interface PhaseFeedback {
  feedback: string;
  priorityJoint: string | null;
}

export interface CoachOutput {
  source: 'claude' | 'fallback';
  perPhaseFeedback: Partial<Record<string, PhaseFeedback>>;
  overallFeedback: string;
  drillNames: string[];
  progressNote: string | null;
}

export interface StillUrls {
  setup: string | null;
  dip: string | null;
  release: string | null;
  followThrough: string | null;
}

export interface ReferenceMedia {
  videoUrl: string | null;
  stillUrls: StillUrls | null;
}

export interface AttemptView {
  attemptId: string;
  skill: string;
  status: ProcessingStatus | null;
  error: unknown | null;
  createdAt: string;
  videoUrl: string | null;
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
  metrics: Array<{ name: string; label: string; unit: 'deg' | 's' | 'ratio' }>;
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

export function getSkillContent(skill: string): Promise<SkillContent> {
  return request(`/v1/skills/${encodeURIComponent(skill)}/content`);
}

export function getReferenceBand(skill: string): Promise<ReferenceBand> {
  return request(`/v1/reference-band?skill=${encodeURIComponent(skill)}`);
}

/** `extension` (no dot, e.g. "mov") only shapes the row's (unused - ADR
 * 0015, no attempt video is ever uploaded) `storage_path` placeholder - see
 * app/lib/attemptPaths.ts's own doc comment for why it still has to match
 * the local recording's real format rather than an assumed one. */
export async function createAttempt(skill: string, extension: string): Promise<{ attemptId: string }> {
  return request('/v1/attempts', { method: 'POST', body: JSON.stringify({ skill, extension }) });
}

/** Call once the 4 stills from a successful `submitOnDeviceExtraction` have
 * all uploaded to their `stillUploadUrls` - triggers base-still rendering. */
export async function submitAttempt(attemptId: string): Promise<{ status: string }> {
  return request(`/v1/attempts/${attemptId}/submit`, { method: 'POST' });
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

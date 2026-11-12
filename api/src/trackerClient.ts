import type { SkillDefinition } from 'pipeline';

/**
 * The api's side of the GPU tracker's HTTP contract (tracker/src/tracker/service.py,
 * docs/DEPLOYMENT.md § GPU tracker): submit a job, and authenticate the callback.
 */

/** Where the tracker POSTs each job's result; never behind a user session. */
export const TRACKER_CALLBACK_PATH = '/v1/internal/tracker-callback';
export const TRACKER_SECRET_HEADER = 'x-tracker-secret';

/** `submit` is a Modal web endpoint that only spawns the GPU job, but its own
 * container can cold-start; 30 s bounds that without holding the request open
 * for the whole Edge Function budget. */
const SUBMIT_TIMEOUT_MS = 30_000;

export interface TrackerConfig {
  submitUrl: string;
  submitToken: string;
  callbackSecret: string;
  /** The api's public base URL; the callback goes to `${publicUrl}${TRACKER_CALLBACK_PATH}`. */
  publicUrl: string;
}

/** In the order they are reported when missing. */
const ENV_NAMES: Record<keyof TrackerConfig, string> = {
  submitUrl: 'TRACKER_SUBMIT_URL',
  submitToken: 'TRACKER_SUBMIT_TOKEN',
  callbackSecret: 'TRACKER_CALLBACK_SECRET',
  publicUrl: 'API_PUBLIC_URL',
};

export class TrackerNotConfiguredError extends Error {
  constructor(readonly missing: string[]) {
    super(`tracker not configured: ${missing.join(', ')}`);
    this.name = 'TrackerNotConfiguredError';
  }
}

export class TrackerSubmitError extends Error {
  constructor(message: string, readonly cause?: unknown) {
    super(message);
    this.name = 'TrackerSubmitError';
  }
}

/** One mapping from environment names, for both the Edge Function (Deno.env)
 * and the local server (process.env). Read once at startup, not required
 * there: a missing setting must disable only the tracking routes - with a
 * named 503 - and never take the rest of the api down with it. */
export function trackerConfigFromEnv(env: Record<string, string | undefined>): Partial<TrackerConfig> {
  return Object.fromEntries(
    (Object.keys(ENV_NAMES) as Array<keyof TrackerConfig>).map((key) => [key, env[ENV_NAMES[key]]]),
  ) as Partial<TrackerConfig>;
}

/** The full config, or a TrackerNotConfiguredError naming every unset setting
 * at once, so one fix covers them all. Empty strings count as unset. */
export function requireTrackerConfig(config: Partial<TrackerConfig> | undefined): TrackerConfig {
  const missing = (Object.keys(ENV_NAMES) as Array<keyof TrackerConfig>).filter((key) => !config?.[key]);
  if (missing.length > 0) throw new TrackerNotConfiguredError(missing.map((key) => ENV_NAMES[key]));
  return config as TrackerConfig;
}

/** The callback needs only its secret; the other three settings are submit-side. */
export function requireCallbackSecret(config: Partial<TrackerConfig> | undefined): string {
  if (!config?.callbackSecret) throw new TrackerNotConfiguredError([ENV_NAMES.callbackSecret]);
  return config.callbackSecret;
}

export function trackerCallbackUrl(publicUrl: string): string {
  return publicUrl.replace(/\/+$/, '') + TRACKER_CALLBACK_PATH;
}

/**
 * Constant-time secret check. Both sides are hashed first, so the comparison
 * always walks 32 bytes whatever the inputs are: it leaks neither the first
 * differing byte nor the secret's length. Web Crypto, not node:crypto,
 * because this also runs in the Deno Edge Function bundle.
 */
export async function secretMatches(given: string | null | undefined, expected: string): Promise<boolean> {
  if (!expected || typeof given !== 'string') return false;
  const encoder = new TextEncoder();
  const [left, right] = await Promise.all([
    crypto.subtle.digest('SHA-256', encoder.encode(given)),
    crypto.subtle.digest('SHA-256', encoder.encode(expected)),
  ]);
  const a = new Uint8Array(left);
  const b = new Uint8Array(right);
  let difference = 0;
  for (let i = 0; i < a.length; i++) difference |= a[i]! ^ b[i]!;
  return difference === 0;
}

/** The camelCase `TrackRequest` the tracker validates. */
export interface TrackRequest {
  clipId: string;
  videoUrl: string;
  tracksUploadUrl: string;
  objects: NonNullable<SkillDefinition['tracking']>['objects'];
  callbackUrl: string | null;
}

export interface TrackerClient {
  submit(request: TrackRequest): Promise<void>;
}

export function createTrackerClient(config: Pick<TrackerConfig, 'submitUrl' | 'submitToken'>): TrackerClient {
  return {
    async submit(request) {
      let response: Response;
      try {
        response = await fetch(config.submitUrl, {
          method: 'POST',
          headers: { authorization: `Bearer ${config.submitToken}`, 'content-type': 'application/json' },
          body: JSON.stringify(request),
          signal: AbortSignal.timeout(SUBMIT_TIMEOUT_MS),
        });
      } catch (error) {
        throw new TrackerSubmitError(`Tracker submission failed: ${error instanceof Error ? error.message : String(error)}`, error);
      }
      // The body is never quoted: a validation error from the tracker can
      // echo the request back, and its signed URLs are credentials.
      if (response.status !== 202) throw new TrackerSubmitError(`Tracker submission returned ${response.status}`);
    },
  };
}

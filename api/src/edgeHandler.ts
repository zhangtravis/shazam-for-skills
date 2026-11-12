import type { FastifyInstance } from 'fastify';
import type { SupabaseStore } from 'supabase-client';
import { secretMatches, TrackerNotConfiguredError, TRACKER_CALLBACK_PATH, TRACKER_SECRET_HEADER } from './trackerClient.js';

const MAX_BODY_BYTES = 16 * 1024 * 1024;
const AUTH_BODY_BYTES = 4096;
/** The callback body is five short fields; the tracker's error text is a short reason. */
const TRACKER_CALLBACK_BODY_BYTES = 16 * 1024;
/** Enough of a failed route's body to see why in the function logs. */
const LOGGED_ERROR_BODY_CHARS = 500;
const ALLOWED_METHODS = new Set(['GET', 'POST', 'OPTIONS']);

export interface EdgeHandlerDependencies {
  auth: Pick<SupabaseStore, 'verifyAccessToken' | 'createAnonymousSession' | 'refreshSession' | 'consumeApiQuota'>;
  createServer(userId: string): FastifyInstance;
  /** The service-role server for the one route with no user session: the
   * GPU tracker's callback, authenticated by its shared secret instead. */
  createCallbackServer(): FastifyInstance;
  /** Unset means the callback refuses everything (503, logged). */
  trackerCallbackSecret: string | undefined;
  wakeWorker(): Promise<void>;
  waitUntil(task: Promise<void>): void;
  allowedOrigins: string[];
}

class RequestError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

/** Bound the stream itself: Content-Length is optional and caller-controlled. */
async function readBody(request: Request, limit: number): Promise<string | undefined> {
  if (!request.body) return undefined;
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > limit) {
        await reader.cancel();
        throw new RequestError(413, 'Request body is too large');
      }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
  return new TextDecoder().decode(bytes);
}

function routePath(request: Request): string {
  const pathname = new URL(request.url).pathname;
  // Fastify routes on the DECODED path, but the quota meter and the callback
  // switch below match this raw one: `/v1/attempts/x/submit%2Dvideo` reached
  // a paid GPU route unmetered. Nothing legitimate needs an encoded path
  // character (ids are UUIDs, skills are slugs), so refuse rather than decode.
  if (pathname.includes('%')) throw new RequestError(400, 'Encoded characters are not allowed in the request path');
  // Supabase forwards the function name as part of the path; local tests
  // may include the full gateway prefix. Never strip arbitrary substrings.
  return pathname.replace(/^\/functions\/v1\/api(?=\/|$)/, '')
    .replace(/^\/api(?=\/|$)/, '') || '/';
}

async function authResponse(path: string, request: Request, deps: EdgeHandlerDependencies): Promise<Response> {
  if (request.method !== 'POST') throw new RequestError(405, 'Method not allowed');
  let body: Record<string, unknown>;
  try { body = JSON.parse(await readBody(request, AUTH_BODY_BYTES) || '{}'); }
  catch (err) {
    if (err instanceof RequestError) throw err;
    throw new RequestError(400, 'Invalid JSON');
  }
  if (path === '/v1/auth/anonymous') return Response.json(await deps.auth.createAnonymousSession());
  if (!body || typeof body.refresh_token !== 'string' || !body.refresh_token) {
    throw new RequestError(400, 'Missing refresh_token');
  }
  return Response.json(await deps.auth.refreshSession(body.refresh_token));
}

async function authorize(request: Request, path: string, deps: EdgeHandlerDependencies): Promise<string> {
  const match = /^Bearer ([^\s]+)$/i.exec(request.headers.get('authorization') ?? '');
  if (!match) throw new RequestError(401, 'Authentication required');
  const userId = await deps.auth.verifyAccessToken(match[1]);
  if (!userId) throw new RequestError(401, 'Session expired or invalid');
  // Classification is metered like a write even though it stores nothing:
  // it is the one route that spends a Claude call before any row exists.
  // submit-video is metered like submit-extraction. video-upload-url is not:
  // the attempt it signs for was metered at creation, its upsert path keeps
  // that attempt to one Storage object, and a retried upload on a flaky
  // connection must not spend the athlete's attempts.
  const action = request.method !== 'POST' ? null : path === '/v1/attempts' ? 'attempt'
    : /^\/v1\/attempts\/[^/]+\/(?:submit-extraction|submit-video)$/.test(path) ? 'submit'
    : path === '/v1/clip-classification' ? 'classify' : null;
  if (action && !await deps.auth.consumeApiQuota(userId, action)) {
    throw new RequestError(429, 'Attempt limit reached; try again later');
  }
  return userId;
}

async function forward(request: Request, path: string, createServer: () => FastifyInstance, deps: EdgeHandlerDependencies, bodyLimit = MAX_BODY_BYTES): Promise<Response> {
  const payload = await readBody(request, bodyLimit);
  const app = createServer();
  try {
    const headers = Object.fromEntries(request.headers.entries());
    // The adapter decoded the stream; inject must compute its own length.
    delete headers['content-length'];
    delete headers['transfer-encoding'];
    const result = await app.inject({ method: request.method as 'GET' | 'POST',
      url: path + new URL(request.url).search, headers, payload });
    if (result.statusCode >= 500) {
      // The caller gets a generic body; the log keeps the route's own reason
      // (Fastify's logger is off when hosted, so this is the only record).
      console.error('API route failed', request.method, path, result.statusCode, result.body.slice(0, LOGGED_ERROR_BODY_CHARS));
      return Response.json({ error: 'Unable to process request' }, { status: result.statusCode });
    }
    if (result.statusCode < 300 && path.endsWith('/submit-extraction') && result.json().status === 'analyzing') {
      deps.waitUntil(deps.wakeWorker().catch(err => console.error('Worker wake-up failed; scheduled recovery will retry', err)));
    }
    return new Response(result.statusCode === 204 ? null : result.body, { status: result.statusCode,
      headers: { 'content-type': String(result.headers['content-type'] ?? 'application/json') } });
  } finally { await app.close(); }
}

/** The tracker has no user session: it is let in by its shared secret alone,
 * compared in constant time, before any server or store exists. */
async function trackerCallback(request: Request, path: string, deps: EdgeHandlerDependencies): Promise<Response> {
  if (request.method !== 'POST') throw new RequestError(405, 'Method not allowed');
  if (!deps.trackerCallbackSecret) throw new TrackerNotConfiguredError(['TRACKER_CALLBACK_SECRET']);
  if (!await secretMatches(request.headers.get(TRACKER_SECRET_HEADER), deps.trackerCallbackSecret)) {
    return Response.json({ error: 'invalid tracker secret' }, { status: 401 });
  }
  const response = await forward(request, path, deps.createCallbackServer, deps, TRACKER_CALLBACK_BODY_BYTES);
  // A 204 may have just queued coaching; waking an empty queue is harmless.
  if (response.status === 204) {
    deps.waitUntil(deps.wakeWorker().catch(err => console.error('Worker wake-up failed; scheduled recovery will retry', err)));
  }
  return response;
}

/** Hosted-only boundary. Local Fastify remains usable without a Supabase session. */
export function createEdgeHandler(deps: EdgeHandlerDependencies): (request: Request) => Promise<Response> {
  return async request => {
    let response: Response;
    try {
      const path = routePath(request);
      if (!ALLOWED_METHODS.has(request.method)) throw new RequestError(405, 'Method not allowed');
      if (request.method === 'OPTIONS') response = new Response(null, { status: 204 });
      else if (path === '/health' && request.method === 'GET') response = Response.json({ ok: true });
      else if (path === '/v1/auth/anonymous' || path === '/v1/auth/refresh') response = await authResponse(path, request, deps);
      else if (path === TRACKER_CALLBACK_PATH) response = await trackerCallback(request, path, deps);
      else {
        const userId = await authorize(request, path, deps);
        response = await forward(request, path, () => deps.createServer(userId), deps);
      }
    } catch (err) {
      const status = err instanceof RequestError ? err.status
        : typeof err === 'object' && err !== null && 'statusCode' in err && [401, 429].includes(Number(err.statusCode)) ? Number(err.statusCode) : 503;
      if (status >= 500) console.error('Hosted API request failed', err);
      response = Response.json({ error: status >= 500 ? 'Service temporarily unavailable'
        : status === 401 ? 'Session expired or invalid' : (err as Error).message }, { status });
    }
    response.headers.set('cache-control', 'no-store');
    const origin = request.headers.get('origin');
    if (origin && deps.allowedOrigins.includes(origin)) {
      response.headers.set('access-control-allow-origin', origin);
      response.headers.set('vary', 'Origin');
      response.headers.set('access-control-allow-headers', 'authorization, content-type, apikey');
      response.headers.set('access-control-allow-methods', 'GET, POST, OPTIONS');
    }
    return response;
  };
}

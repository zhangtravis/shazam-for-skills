import type { FastifyInstance } from 'fastify';
import type { SupabaseStore } from 'supabase-client';

const MAX_BODY_BYTES = 16 * 1024 * 1024;
const AUTH_BODY_BYTES = 4096;
const ALLOWED_METHODS = new Set(['GET', 'POST', 'OPTIONS']);

export interface EdgeHandlerDependencies {
  auth: Pick<SupabaseStore, 'verifyAccessToken' | 'createAnonymousSession' | 'refreshSession' | 'consumeApiQuota'>;
  createServer(userId: string): FastifyInstance;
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
  const action = request.method !== 'POST' ? null : path === '/v1/attempts' ? 'attempt'
    : /^\/v1\/attempts\/[^/]+\/submit-extraction$/.test(path) ? 'submit'
    : path === '/v1/clip-classification' ? 'classify' : null;
  if (action && !await deps.auth.consumeApiQuota(userId, action)) {
    throw new RequestError(429, 'Attempt limit reached; try again later');
  }
  return userId;
}

async function forward(request: Request, path: string, userId: string, deps: EdgeHandlerDependencies): Promise<Response> {
  const payload = await readBody(request, MAX_BODY_BYTES);
  const app = deps.createServer(userId);
  try {
    const headers = Object.fromEntries(request.headers.entries());
    // The adapter decoded the stream; inject must compute its own length.
    delete headers['content-length'];
    delete headers['transfer-encoding'];
    const result = await app.inject({ method: request.method as 'GET' | 'POST',
      url: path + new URL(request.url).search, headers, payload });
    if (result.statusCode >= 500) {
      console.error('API route failed', request.method, path, result.statusCode);
      return Response.json({ error: 'Unable to process request' }, { status: result.statusCode });
    }
    if (result.statusCode < 300 && path.endsWith('/submit-extraction') && result.json().status === 'analyzing') {
      deps.waitUntil(deps.wakeWorker().catch(err => console.error('Worker wake-up failed; scheduled recovery will retry', err)));
    }
    return new Response(result.body, { status: result.statusCode,
      headers: { 'content-type': String(result.headers['content-type'] ?? 'application/json') } });
  } finally { await app.close(); }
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
      else response = await forward(request, path, await authorize(request, path, deps), deps);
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

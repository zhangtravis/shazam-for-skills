import Fastify from 'fastify';
import { describe, it, expect, vi } from 'vitest';
import { createEdgeHandler, type EdgeHandlerDependencies } from '../src/edgeHandler';

function setup(overrides: Partial<EdgeHandlerDependencies> = {}) {
  const auth = {
    verifyAccessToken: vi.fn().mockResolvedValue('user-one'),
    createAnonymousSession: vi.fn().mockResolvedValue({ access_token: 'access', refresh_token: 'refresh', expires_at: 123 }),
    refreshSession: vi.fn().mockResolvedValue({ access_token: 'new', refresh_token: 'new-refresh', expires_at: 456 }),
    consumeApiQuota: vi.fn().mockResolvedValue(true),
  };
  const deps: EdgeHandlerDependencies = { auth, allowedOrigins: ['https://app.test'],
    createServer: vi.fn(userId => {
      const server = Fastify();
      server.get('/v1/attempts', async req => ({ userId, query: req.query }));
      server.post('/v1/attempts', async req => req.body);
      server.post('/v1/attempts/id/submit-extraction', async () => ({ status: 'analyzing' }));
      server.post('/v1/clip-classification', async () => ({ skill: 'golf-iron-swing' }));
      server.post('/v1/attempts/id/submit-video', async () => ({ status: 'tracking' }));
      server.post('/v1/attempts/id/video-upload-url', async () => ({ uploadUrl: 'https://upload' }));
      server.get('/v1/broken', async () => { throw new Error('secret database address'); });
      return server;
    }),
    createCallbackServer: vi.fn(() => {
      const server = Fastify();
      // As the real route answers: 200 for a progress event, 204 for the final callback.
      server.post('/v1/internal/tracker-callback', async (req, reply) =>
        (req.body as { status?: string }).status === 'progress' ? reply.code(200).send({ recorded: true }) : reply.code(204).send());
      return server;
    }),
    trackerCallbackSecret: 'callback-secret',
    wakeWorker: vi.fn().mockResolvedValue(undefined), waitUntil: vi.fn(), ...overrides };
  const handler = createEdgeHandler(deps);
  const request = (path: string, init: RequestInit = {}) => handler(new Request(`https://project.supabase.co/functions/v1/api${path}`, {
    ...init, headers: { authorization: 'Bearer token', ...init.headers },
  }));
  return { deps, auth, request, handler };
}

describe('hosted API boundary', () => {
  it('preserves route prefix, query and verified identity', async () => {
    const { request, auth } = setup();
    const response = await request('/v1/attempts?skill=golf');
    expect(await response.json()).toEqual({ userId: 'user-one', query: { skill: 'golf' } });
    expect(auth.verifyAccessToken).toHaveBeenCalledWith('token');
    expect(response.headers.get('cache-control')).toBe('no-store');
  });
  it('rejects missing and invalid credentials before constructing the server', async () => {
    const { request, deps, auth } = setup();
    expect((await request('/v1/attempts', { headers: { authorization: '' } })).status).toBe(401);
    auth.verifyAccessToken.mockResolvedValue(null);
    expect((await request('/v1/attempts')).status).toBe(401);
    expect(deps.createServer).not.toHaveBeenCalled();
  });
  it('forwards JSON and enforces persisted write quotas', async () => {
    const { request, auth } = setup();
    const init = { method: 'POST', body: JSON.stringify({ skill: 'golf' }), headers: { 'content-type': 'application/json' } };
    expect(await (await request('/v1/attempts', init)).json()).toEqual({ skill: 'golf' });
    expect(auth.consumeApiQuota).toHaveBeenCalledWith('user-one', 'attempt');
    auth.consumeApiQuota.mockResolvedValue(false);
    expect((await request('/v1/attempts', init)).status).toBe(429);
  });
  // Detection stores nothing, so nothing else caps it - without this an
  // account could spend Claude calls in a loop by re-picking a clip.
  it('meters clip classification, the one route that spends a model call with no row to show for it', async () => {
    const { request, auth } = setup();
    const init = { method: 'POST', body: JSON.stringify({ images: ['x'] }), headers: { 'content-type': 'application/json' } };
    expect((await request('/v1/clip-classification', init)).status).toBe(200);
    expect(auth.consumeApiQuota).toHaveBeenCalledWith('user-one', 'classify');
    auth.consumeApiQuota.mockResolvedValue(false);
    expect((await request('/v1/clip-classification', init)).status).toBe(429);
  });
  it('rejects a streamed oversized request even without a content length', async () => {
    const { request, deps } = setup();
    const response = await request('/v1/attempts', { method: 'POST', body: 'x'.repeat(16 * 1024 * 1024 + 1) });
    expect(response.status).toBe(413);
    expect(deps.createServer).not.toHaveBeenCalled();
  });
  it('wakes the worker after accepted extraction submission', async () => {
    const { request, deps } = setup();
    expect((await request('/v1/attempts/id/submit-extraction', { method: 'POST' })).status).toBe(200);
    expect(deps.wakeWorker).toHaveBeenCalledOnce();
    expect(deps.waitUntil).toHaveBeenCalledOnce();
  });
  it('keeps a queued submission successful when worker wake-up fails', async () => {
    const { request, deps } = setup({ wakeWorker: vi.fn().mockRejectedValue(new Error('offline')) });
    expect((await request('/v1/attempts/id/submit-extraction', { method: 'POST' })).status).toBe(200);
    await expect(vi.mocked(deps.waitUntil).mock.calls[0][0]).resolves.toBeUndefined();
  });
  it('never returns internal route errors to the caller', async () => {
    const response = await setup().request('/v1/broken');
    expect(response.status).toBe(500);
    expect(await response.text()).not.toContain('secret database');
  });
  it('allows health and preflight without user credentials and restricts browser origins', async () => {
    const { request } = setup();
    expect((await request('/health', { headers: { authorization: '' } })).status).toBe(200);
    const response = await request('/v1/attempts', { method: 'OPTIONS', headers: { authorization: '', origin: 'https://app.test' } });
    expect(response.status).toBe(204);
    expect(response.headers.get('access-control-allow-origin')).toBe('https://app.test');
    expect((await request('/health', { headers: { origin: 'https://evil.test' } })).headers.has('access-control-allow-origin')).toBe(false);
  });
  it('creates and refreshes sessions with bounded validated bodies', async () => {
    const { request, auth } = setup();
    expect((await request('/v1/auth/anonymous', { method: 'POST' })).status).toBe(200);
    expect(auth.createAnonymousSession).toHaveBeenCalledOnce();
    expect((await request('/v1/auth/refresh', { method: 'POST', body: '{' })).status).toBe(400);
    expect((await request('/v1/auth/refresh', { method: 'POST', body: '{}' })).status).toBe(400);
    expect((await request('/v1/auth/refresh', { method: 'POST', body: JSON.stringify({ refresh_token: 'old' }) })).status).toBe(200);
    expect(auth.refreshSession).toHaveBeenCalledWith('old');
    expect((await request('/v1/auth/anonymous', { method: 'POST', body: 'x'.repeat(4097) })).status).toBe(413);
    expect((await request('/v1/auth/anonymous')).status).toBe(405);
  });
  it('surfaces provider failures without leaking credentials', async () => {
    const { request, auth } = setup();
    auth.createAnonymousSession.mockRejectedValue(new Error('provider credential leak'));
    const res = await request('/v1/auth/anonymous', { method: 'POST' });
    expect(res.status).toBe(503);
    expect(await res.text()).not.toContain('credential');
    auth.createAnonymousSession.mockRejectedValue(Object.assign(new Error('rate limited'), { statusCode: 429 }));
    expect((await request('/v1/auth/anonymous', { method: 'POST' })).status).toBe(429);
    auth.refreshSession.mockRejectedValue(Object.assign(new Error('bad refresh'), { statusCode: 401 }));
    expect((await request('/v1/auth/refresh', { method: 'POST', body: JSON.stringify({ refresh_token: 'old' }) })).status).toBe(401);
  });
});

describe('server tracking boundary', () => {
  const callbackInit = (secret: string | null): RequestInit => ({
    method: 'POST', body: JSON.stringify({ clipId: 'c', status: 'ok', trackerVersion: 'v', gpuSeconds: 1 }),
    headers: { 'content-type': 'application/json', authorization: '', ...(secret === null ? {} : { 'x-tracker-secret': secret }) },
  });

  it('isolates tracker callbacks from user authentication and requires the secret', async () => {
    const { request, auth, deps } = setup();
    for (const secret of [null, '', 'wrong', 'callback-secre']) {
      const response = await request('/v1/internal/tracker-callback', callbackInit(secret));
      expect(response.status).toBe(401);
      expect(await response.json()).toEqual({ error: 'invalid tracker secret' });
    }
    expect(deps.createCallbackServer).not.toHaveBeenCalled();
    const accepted = await request('/v1/internal/tracker-callback', callbackInit('callback-secret'));
    expect(accepted.status).toBe(204);
    expect(await accepted.text()).toBe('');
    expect(auth.verifyAccessToken).not.toHaveBeenCalled();
    expect(auth.consumeApiQuota).not.toHaveBeenCalled();
    expect(deps.createServer).not.toHaveBeenCalled();
    // The callback may just have queued coaching.
    expect(deps.wakeWorker).toHaveBeenCalledOnce();
  });

  it('a progress event goes through the same secret check but never wakes the coach worker', async () => {
    const { request, deps } = setup();
    const progressInit = (secret: string): RequestInit => ({
      method: 'POST', body: JSON.stringify({ clipId: 'c', status: 'progress', stage: 'body', fraction: 0.5 }),
      headers: { 'content-type': 'application/json', authorization: '', 'x-tracker-secret': secret },
    });
    expect((await request('/v1/internal/tracker-callback', progressInit('wrong'))).status).toBe(401);
    const accepted = await request('/v1/internal/tracker-callback', progressInit('callback-secret'));
    expect(accepted.status).toBe(200);
    expect(await accepted.json()).toEqual({ recorded: true });
    // Once a second per tracked attempt: waking the worker each time would be wasted invocations.
    expect(deps.wakeWorker).not.toHaveBeenCalled();
  });

  it('refuses every callback, loudly, when the secret is not configured', async () => {
    const { request, deps } = setup({ trackerCallbackSecret: undefined });
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    for (const secret of [null, '']) {
      expect((await request('/v1/internal/tracker-callback', callbackInit(secret))).status).toBe(503);
    }
    expect(deps.createCallbackServer).not.toHaveBeenCalled();
    expect(String(logged.mock.calls[0]?.[1])).toContain('tracker not configured: TRACKER_CALLBACK_SECRET');
    logged.mockRestore();
  });

  // Fastify routes on the DECODED path while the quota meter and the callback
  // switch match the raw one, so an encoded character reached paid routes
  // unmetered. Nothing legitimate needs one: ids are UUIDs, skills are slugs.
  it('rejects a percent-encoded path before metering, authenticating or routing', async () => {
    const { request, auth, deps } = setup();
    const post = { method: 'POST', body: '{}', headers: { 'content-type': 'application/json' } };
    for (const path of ['/v1/attempts/id/submit%2Dvideo', '/v1/attempt%73', '/v1/clip%2Dclassification']) {
      const response = await request(path, post);
      expect(response.status, path).toBe(400);
    }
    const callback = await request('/v1/internal/tracker%2Dcallback', { ...post, headers: { ...post.headers, 'x-tracker-secret': 'callback-secret' } });
    expect(callback.status).toBe(400);
    expect(auth.verifyAccessToken).not.toHaveBeenCalled();
    expect(auth.consumeApiQuota).not.toHaveBeenCalled();
    expect(deps.createServer).not.toHaveBeenCalled();
    expect(deps.createCallbackServer).not.toHaveBeenCalled();
  });

  it('still accepts percent-encoding in the query string', async () => {
    const { request } = setup();
    const response = await request('/v1/attempts?skill=golf%2Diron');
    expect(response.status).toBe(200);
    expect(((await response.json()) as { query: unknown }).query).toEqual({ skill: 'golf-iron' });
  });

  it('accepts only POST on the callback path', async () => {
    const { request } = setup();
    expect((await request('/v1/internal/tracker-callback', { method: 'GET', headers: { 'x-tracker-secret': 'callback-secret' } })).status).toBe(405);
  });

  it('meters submit-video as a submission; an upload URL is covered by the attempt it belongs to', async () => {
    const { request, auth } = setup();
    expect((await request('/v1/attempts/id/submit-video', { method: 'POST' })).status).toBe(200);
    expect(auth.consumeApiQuota).toHaveBeenCalledWith('user-one', 'submit');
    auth.consumeApiQuota.mockClear();
    expect((await request('/v1/attempts/id/video-upload-url', { method: 'POST' })).status).toBe(200);
    expect(auth.consumeApiQuota).not.toHaveBeenCalled();
  });

  it('logs the body of a failed route server-side while the caller still sees a generic error', async () => {
    const createServer = vi.fn(() => {
      const server = Fastify();
      server.post('/v1/attempts/id/submit-video', async (_req, reply) => reply.code(503).send({ error: 'tracker not configured: API_PUBLIC_URL' }));
      return server;
    });
    const { request } = setup({ createServer });
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    const response = await request('/v1/attempts/id/submit-video', { method: 'POST' });
    expect(response.status).toBe(503);
    expect(await response.text()).not.toContain('API_PUBLIC_URL');
    expect(JSON.stringify(logged.mock.calls)).toContain('tracker not configured: API_PUBLIC_URL');
    logged.mockRestore();
  });
});

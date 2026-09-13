import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const config = vi.hoisted(() => ({
  apiUrl: 'https://project.supabase.co/functions/v1/api',
  apiAuth: undefined as string | undefined,
}));

vi.mock('expo-constants', () => ({ default: { expoConfig: { extra: config } } }));
vi.mock('./sessionStorage', () => ({
  getAnonymousSessionStorage: () => {
    let value: string | null = null;
    return {
      read: async () => value,
      write: async (next: string) => { value = next; },
    };
  },
}));

describe('hosted API anonymous authorization', () => {
  beforeEach(() => {
    vi.resetModules();
    config.apiUrl = 'https://project.supabase.co/functions/v1/api';
    config.apiAuth = undefined;
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('creates an anonymous session and attaches its access token', async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url, init });
      if (url.endsWith('/v1/auth/anonymous')) {
        return response({ access_token: 'access-1', refresh_token: 'refresh-1', expires_at: 9_999_999_999 });
      }
      return response(['basketball-free-throw']);
    }));
    const { listSkills } = await import('./api');

    await expect(listSkills()).resolves.toEqual(['basketball-free-throw']);
    expect(calls).toHaveLength(2);
    expect(calls[1].init?.headers).toMatchObject({ Authorization: 'Bearer access-1' });
  });

  it('refreshes only once for concurrent 401s and retries each request once', async () => {
    let refreshCalls = 0;
    let protectedCalls = 0;
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      if (url.endsWith('/v1/auth/anonymous')) {
        return response({ access_token: 'access-1', refresh_token: 'refresh-1', expires_at: 9_999_999_999 });
      }
      if (url.endsWith('/v1/auth/refresh')) {
        refreshCalls += 1;
        return response({ access_token: 'access-2', refresh_token: 'refresh-2', expires_at: 9_999_999_999 });
      }
      protectedCalls += 1;
      const authorization = (init?.headers as Record<string, string>)?.Authorization;
      return authorization === 'Bearer access-1' ? response({ error: 'expired' }, 401) : response(['skill']);
    }));
    const { listSkills } = await import('./api');

    await expect(Promise.all([listSkills(), listSkills()])).resolves.toEqual([['skill'], ['skill']]);
    expect(refreshCalls).toBe(1);
    expect(protectedCalls).toBe(4);
  });

  it('keeps local API calls unauthenticated unless explicitly configured', async () => {
    config.apiUrl = 'http://localhost:8788';
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => response(['local-skill']));
    vi.stubGlobal('fetch', fetchMock);
    const { listSkills } = await import('./api');

    await expect(listSkills()).resolves.toEqual(['local-skill']);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][1]?.headers).not.toHaveProperty('Authorization');
  });

  it('can explicitly enable anonymous auth for a non-hosted API URL', async () => {
    config.apiUrl = 'https://api.example.com';
    config.apiAuth = 'anonymous';
    const fetchMock = vi.fn(async (url: string) => url.endsWith('/v1/auth/anonymous')
      ? response({ access_token: 'configured-access', refresh_token: 'refresh', expires_at: 9_999_999_999 })
      : response(['skill']));
    vi.stubGlobal('fetch', fetchMock);
    const { listSkills } = await import('./api');

    await listSkills();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('times out anonymous session acquisition when the auth endpoint stalls', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('fetch', vi.fn((_url: string, init?: RequestInit) => new Promise((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
    })));
    const { listSkills } = await import('./api');

    // A timeout is retryable (session creation shares api.ts's withRetry
    // policy - see api.test.ts's identical reasoning), so a stalled auth
    // endpoint now has to time out for all three attempts, with a backoff
    // between each, before this finally gives up.
    const assertion = expect(listSkills()).rejects.toThrow(/auth\/anonymous timed out after 15000ms/);
    await vi.advanceTimersByTimeAsync(15_000 + 500 + 15_000 + 1_500 + 15_000);
    await assertion;
  });

  it('retries a 401 once with the original request body', async () => {
    const protectedBodies: BodyInit[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      if (url.endsWith('/v1/auth/anonymous')) {
        return response({ access_token: 'access-1', refresh_token: 'refresh-1', expires_at: 9_999_999_999 });
      }
      if (url.endsWith('/v1/auth/refresh')) {
        return response({ access_token: 'access-2', refresh_token: 'refresh-2', expires_at: 9_999_999_999 });
      }
      protectedBodies.push(init!.body!);
      return protectedBodies.length === 1 ? response({ error: 'expired' }, 401) : response({ attemptId: 'attempt-1' });
    }));
    const { createAttempt } = await import('./api');

    await expect(createAttempt('golf-iron-swing', 'mov')).resolves.toEqual({ attemptId: 'attempt-1' });
    expect(protectedBodies).toEqual([
      JSON.stringify({ skill: 'golf-iron-swing', extension: 'mov' }),
      JSON.stringify({ skill: 'golf-iron-swing', extension: 'mov' }),
    ]);
  });
});

function response(body: unknown, status = 200) {
  return {
    ok: status < 400,
    status,
    json: async () => body,
    text: async () => JSON.stringify(body),
  };
}

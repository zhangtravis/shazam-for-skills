import { describe, expect, it, vi } from 'vitest';

import { AnonymousSessionManager, type SessionStorage, type SessionTokens } from './anonymousSession';

const SESSION: SessionTokens = {
  accessToken: 'access-1',
  refreshToken: 'refresh-1',
  expiresAt: 2_000,
};

function memoryStorage(initial: string | null = null): SessionStorage & { value: string | null } {
  return {
    value: initial,
    async read() { return this.value; },
    async write(value) { this.value = value; },
  };
}

describe('AnonymousSessionManager', () => {
  it('creates and persists only one anonymous session for concurrent initialization', async () => {
    const storage = memoryStorage();
    const create = vi.fn(async () => SESSION);
    const manager = new AnonymousSessionManager({ storage, create, refresh: vi.fn(), now: () => 1_000 });

    await expect(Promise.all([manager.getAccessToken(), manager.getAccessToken()])).resolves.toEqual([
      'access-1',
      'access-1',
    ]);
    expect(create).toHaveBeenCalledTimes(1);
    expect(storage.value).toBe(JSON.stringify({ refreshToken: 'refresh-1', expiresAt: 2_000 }));
  });

  it('refreshes an expired in-memory session once for concurrent callers', async () => {
    const storage = memoryStorage();
    let now = 1_000;
    const refresh = vi.fn(async () => ({ ...SESSION, accessToken: 'access-2', expiresAt: 3_000 }));
    const manager = new AnonymousSessionManager({
      storage,
      create: vi.fn(async () => SESSION),
      refresh,
      now: () => now,
      expirySkewSeconds: 0,
    });
    await manager.getAccessToken();
    now = 2_000;

    await expect(Promise.all([manager.getAccessToken(), manager.getAccessToken()])).resolves.toEqual([
      'access-2',
      'access-2',
    ]);
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(refresh).toHaveBeenCalledWith('refresh-1');
  });

  it('uses a persisted refresh token instead of creating a new identity after restart', async () => {
    const storage = memoryStorage(JSON.stringify({ refreshToken: 'saved-refresh', expiresAt: 900 }));
    const create = vi.fn(async () => SESSION);
    const refresh = vi.fn(async () => SESSION);
    const manager = new AnonymousSessionManager({ storage, create, refresh, now: () => 1_000 });

    await expect(manager.getAccessToken()).resolves.toBe('access-1');
    expect(refresh).toHaveBeenCalledWith('saved-refresh');
    expect(create).not.toHaveBeenCalled();
  });

  it('surfaces refresh failure without silently creating a replacement identity', async () => {
    const storage = memoryStorage(JSON.stringify({ refreshToken: 'invalid-refresh', expiresAt: 900 }));
    const create = vi.fn(async () => SESSION);
    const manager = new AnonymousSessionManager({
      storage,
      create,
      refresh: vi.fn(async () => { throw new Error('refresh rejected'); }),
      now: () => 1_000,
    });

    await expect(manager.getAccessToken()).rejects.toThrow(/refresh rejected/);
    expect(create).not.toHaveBeenCalled();
    expect(storage.value).toContain('invalid-refresh');
  });

  it('surfaces corrupt persisted state instead of creating a replacement identity', async () => {
    const storage = memoryStorage('{broken');
    const create = vi.fn(async () => SESSION);
    const manager = new AnonymousSessionManager({ storage, create, refresh: vi.fn(), now: () => 1_000 });

    await expect(manager.getAccessToken()).rejects.toThrow(/corrupt/i);
    expect(create).not.toHaveBeenCalled();
  });

  it('coalesces concurrent 401 refreshes and returns the already-refreshed token to late callers', async () => {
    const storage = memoryStorage();
    const refresh = vi.fn(async () => ({ ...SESSION, accessToken: 'access-2' }));
    const manager = new AnonymousSessionManager({ storage, create: vi.fn(async () => SESSION), refresh, now: () => 1_000 });
    const rejectedToken = await manager.getAccessToken();

    await expect(Promise.all([
      manager.refreshAfterUnauthorized(rejectedToken),
      manager.refreshAfterUnauthorized(rejectedToken),
    ])).resolves.toEqual(['access-2', 'access-2']);
    await expect(manager.refreshAfterUnauthorized(rejectedToken)).resolves.toBe('access-2');
    expect(refresh).toHaveBeenCalledTimes(1);
  });
});

it('retries failed credential persistence before allowing requests, without creating another identity', async () => {
  const storage = memoryStorage();
  const write = vi.spyOn(storage, 'write').mockRejectedValueOnce(new Error('keychain unavailable'));
  const create = vi.fn(async () => SESSION);
  const manager = new AnonymousSessionManager({ storage, create, refresh: vi.fn(), now: () => 1000 });
  await expect(manager.getAccessToken()).rejects.toThrow('keychain unavailable');
  await expect(manager.getAccessToken()).resolves.toBe('access-1');
  expect(write).toHaveBeenCalledTimes(2);
  expect(create).toHaveBeenCalledOnce();
  expect(storage.value).toContain('refresh-1');
});

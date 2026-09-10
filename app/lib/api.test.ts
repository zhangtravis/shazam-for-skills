import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// expo-constants is where the API base URL comes from (app.config.js `extra`)
// and does not exist off-device - stubbed so importing api.ts works at all.
vi.mock('expo-constants', () => ({ default: { expoConfig: { extra: { apiUrl: 'http://api.test' } } } }));

import { getStillUploadUrls, listSkills } from './api';

/** A fetch that never settles on its own, the way a request whose response
 * never arrives behaves - it resolves only if something aborts its signal. */
function hangingFetch() {
  return vi.fn((_url: string, init?: RequestInit) => new Promise((_resolve, reject) => {
    init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
  }));
}

function jsonFetch(body: unknown, status = 200) {
  return vi.fn(async () => ({
    ok: status < 400,
    status,
    json: async () => body,
    text: async () => JSON.stringify(body),
  }));
}

describe('request timeouts', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  // The 2026-09-01 golf bug's second half: `api` replied 413 mid-upload, the
  // response never surfaced to the app, and with no timeout the record screen
  // waited forever on "Uploading… 0%". A stalled request must FAIL, so the
  // screen can show its error banner.
  it('fails a request that never comes back, rather than hanging forever', async () => {
    vi.stubGlobal('fetch', hangingFetch());

    const pending = listSkills();
    const assertion = expect(pending).rejects.toThrow(/timed out/);
    await vi.advanceTimersByTimeAsync(120_000);
    await assertion;
  });

  it('names the call that stalled - a bare "Aborted" says nothing about which request it was', async () => {
    vi.stubGlobal('fetch', hangingFetch());

    const pending = getStillUploadUrls('clip-1');
    const assertion = expect(pending).rejects.toThrow(/POST \/v1\/attempts\/clip-1\/still-upload-urls/);
    await vi.advanceTimersByTimeAsync(120_000);
    await assertion;
  });

  it('does not abort a request that answers in time', async () => {
    vi.stubGlobal('fetch', jsonFetch(['basketball-free-throw', 'golf-iron-swing']));

    await expect(listSkills()).resolves.toEqual(['basketball-free-throw', 'golf-iron-swing']);
    // Nothing left armed to fire at a later, unrelated moment.
    expect(vi.getTimerCount()).toBe(0);
  });

  it('still reports a real HTTP error as itself, not as a timeout', async () => {
    vi.stubGlobal('fetch', jsonFetch({ error: 'Payload Too Large' }, 413));

    await expect(listSkills()).rejects.toThrow(/413/);
    expect(vi.getTimerCount()).toBe(0);
  });
});

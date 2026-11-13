import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// expo-constants is where the API base URL comes from (app.config.js `extra`)
// and does not exist off-device - stubbed so importing api.ts works at all.
vi.mock('expo-constants', () => ({ default: { expoConfig: { extra: { apiUrl: 'http://api.test' } } } }));

import { clearReferenceFrameCache, getPhaseFrames, getReferenceFrames, getStillUploadUrls, getVideoUploadUrl, listSkills, submitVideo } from './api';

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
  //
  // A timeout is retryable (it's exactly the "slow network" case retries
  // exist for), so a request that NEVER comes back now has to time out,
  // back off, and time out again for every attempt before it finally gives
  // up - three timeouts and two backoff delays with the current policy.
  // Advancing by their sum in one call is what real time would do; fake
  // timers need it spelled out because nothing here waits in wall-clock time.
  const TOTAL_RETRY_WAIT_MS = 120_000 + 500 + 120_000 + 1_500 + 120_000;

  it('fails a request that never comes back, rather than hanging forever', async () => {
    vi.stubGlobal('fetch', hangingFetch());

    const pending = listSkills();
    const assertion = expect(pending).rejects.toThrow(/timed out/);
    await vi.advanceTimersByTimeAsync(TOTAL_RETRY_WAIT_MS);
    await assertion;
  });

  it('names the call that stalled - a bare "Aborted" says nothing about which request it was', async () => {
    vi.stubGlobal('fetch', hangingFetch());

    const pending = getStillUploadUrls('clip-1');
    const assertion = expect(pending).rejects.toThrow(/POST \/v1\/attempts\/clip-1\/still-upload-urls/);
    await vi.advanceTimersByTimeAsync(TOTAL_RETRY_WAIT_MS);
    await assertion;
  });

  it('retries a stalled request rather than giving up after one timeout', async () => {
    let calls = 0;
    vi.stubGlobal('fetch', vi.fn((_url: string, init?: RequestInit) => {
      calls += 1;
      // Only the LAST attempt ever answers - proves every earlier attempt
      // really did time out and get retried, not just that the call count
      // happens to be right for some other reason (e.g. StrictMode double-
      // invoking something).
      if (calls < 3) {
        return new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
        });
      }
      return Promise.resolve({ ok: true, status: 200, json: async () => ['basketball-free-throw'] });
    }));

    const pending = listSkills();
    await vi.advanceTimersByTimeAsync(TOTAL_RETRY_WAIT_MS);
    await expect(pending).resolves.toEqual(['basketball-free-throw']);
    expect(calls).toBe(3);
  });

  it('does not retry a real client error - a 4xx will not change on a second try', async () => {
    const fetchMock = jsonFetch({ error: 'unknown skill' }, 400);
    vi.stubGlobal('fetch', fetchMock);

    await expect(listSkills()).rejects.toThrow(/400/);
    expect(fetchMock).toHaveBeenCalledOnce();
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

describe('getReferenceFrames', () => {
  beforeEach(() => {
    clearReferenceFrameCache();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('caches the result, so two successive calls for the same skill issue only one request', async () => {
    const fetchMock = jsonFetch({ side: 'right', frames: { setup: [[0, 0]], top: [[1, 1]] } });
    vi.stubGlobal('fetch', fetchMock);

    await getReferenceFrames('golf-iron-swing');
    await getReferenceFrames('golf-iron-swing');

    // Both calls satisfied by one underlying fetch.
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it('returns null when the request fails, rather than throwing', async () => {
    vi.stubGlobal('fetch', jsonFetch({ error: 'Not Found' }, 404));

    const result = await getReferenceFrames('unknown-skill');

    expect(result).toBeNull();
  });

  it('evicts the cache on failure, so a subsequent call issues a fresh request', async () => {
    const fetchMock = jsonFetch({ error: 'Not Found' }, 404);
    vi.stubGlobal('fetch', fetchMock);

    // First call fails.
    const result1 = await getReferenceFrames('golf-iron-swing');
    expect(result1).toBeNull();

    // Second call should issue a new request (cache was evicted).
    const result2 = await getReferenceFrames('golf-iron-swing');
    expect(result2).toBeNull();

    // Two separate requests, not one cached.
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

describe('server tracking calls', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  // No body, so no JSON Content-Type: Fastify rejects that pair before the
  // route runs (see requestOnce).
  it('asks for the attempt video upload URL with a body-less POST', async () => {
    const fetchMock = jsonFetch({ uploadUrl: 'https://storage.example/sign?token=t' });
    vi.stubGlobal('fetch', fetchMock);
    await expect(getVideoUploadUrl('attempt-1')).resolves.toEqual({ uploadUrl: 'https://storage.example/sign?token=t' });
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('http://api.test/v1/attempts/attempt-1/video-upload-url');
    expect(init.method).toBe('POST');
    expect(init.body).toBeUndefined();
    expect((init.headers as Record<string, string>)['Content-Type']).toBeUndefined();
  });

  it("submits the video with the attempt's skill", async () => {
    const fetchMock = jsonFetch({ status: 'tracking' });
    vi.stubGlobal('fetch', fetchMock);
    await expect(submitVideo('attempt-1', 'tennis-forehand')).resolves.toEqual({ status: 'tracking' });
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('http://api.test/v1/attempts/attempt-1/submit-video');
    expect(init.method).toBe('POST');
    expect(JSON.parse(String(init.body))).toEqual({ skill: 'tennis-forehand' });
  });

  it('reads the phase frames the stills are grabbed at', async () => {
    const body = { side: 'right', phases: { contact: { frameIdx: 41, seekMs: 1367, image: null } } };
    const fetchMock = jsonFetch(body);
    vi.stubGlobal('fetch', fetchMock);
    await expect(getPhaseFrames('attempt-1')).resolves.toEqual(body);
    expect((fetchMock.mock.calls[0] as unknown as [string])[0]).toBe('http://api.test/v1/attempts/attempt-1/phase-frames');
  });

  // The record screen decides "this attempt is unusable, start a new one" on
  // a 404/409 and "try the same one again" on anything else.
  it('tags an HTTP failure with its status', async () => {
    vi.stubGlobal('fetch', jsonFetch({ error: 'video upload is closed for this attempt' }, 409));
    const error = await getVideoUploadUrl('attempt-1').then(() => null, (err: unknown) => err);
    expect(error).toMatchObject({ httpStatus: 409, retryable: false });
  });
});

import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createTrackerClient, requireTrackerConfig, secretMatches, trackerCallbackUrl, trackerConfigFromEnv,
  TrackerNotConfiguredError, TrackerSubmitError,
} from '../src/trackerClient';

const config = { submitUrl: 'https://tracker.test/submit', submitToken: 'token', callbackSecret: 'secret', publicUrl: 'https://api.test' };
const request = {
  clipId: 'c', videoUrl: 'https://storage.test/sign/video?token=private', tracksUploadUrl: 'https://storage.test/upload/tracks?token=private',
  objects: [{ name: 'ball', prompt: 'tennis ball' }], callbackUrl: 'https://api.test/v1/internal/tracker-callback',
};

afterEach(() => vi.unstubAllGlobals());

describe('createTrackerClient', () => {
  it('posts the camelCase contract with the submit token, never the callback secret', async () => {
    const fetch = vi.fn(async () => Response.json({ callId: 'fc-1' }, { status: 202 }));
    vi.stubGlobal('fetch', fetch);
    await createTrackerClient(config).submit(request);
    expect(fetch).toHaveBeenCalledWith(config.submitUrl, expect.objectContaining({
      method: 'POST',
      headers: { authorization: 'Bearer token', 'content-type': 'application/json' },
      body: JSON.stringify(request),
    }));
    expect(JSON.stringify(fetch.mock.calls)).not.toContain('secret');
  });

  it('rejects any status but 202 without echoing the body, which can quote signed URLs', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(`bad input ${request.videoUrl}`, { status: 400 })));
    const failure = createTrackerClient(config).submit(request);
    await expect(failure).rejects.toThrow(TrackerSubmitError);
    await expect(failure).rejects.toThrow('Tracker submission returned 400');
    await expect(failure).rejects.not.toThrow(/private/);
  });

  it('wraps a network failure in a named error', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('fetch failed'); }));
    await expect(createTrackerClient(config).submit(request)).rejects.toThrow(/Tracker submission failed: fetch failed/);
  });
});

describe('tracker configuration', () => {
  it('maps the four environment variables', () => {
    expect(trackerConfigFromEnv({
      TRACKER_SUBMIT_URL: 'u', TRACKER_SUBMIT_TOKEN: 't', TRACKER_CALLBACK_SECRET: 's', API_PUBLIC_URL: 'p', OTHER: 'x',
    })).toEqual({ submitUrl: 'u', submitToken: 't', callbackSecret: 's', publicUrl: 'p' });
  });

  it('names every missing or empty setting at once', () => {
    expect(() => requireTrackerConfig({ submitUrl: 'u', submitToken: '', publicUrl: 'p' }))
      .toThrow(new TrackerNotConfiguredError(['TRACKER_SUBMIT_TOKEN', 'TRACKER_CALLBACK_SECRET']));
    expect(() => requireTrackerConfig(undefined)).toThrow('tracker not configured: TRACKER_SUBMIT_URL, TRACKER_SUBMIT_TOKEN, TRACKER_CALLBACK_SECRET, API_PUBLIC_URL');
    expect(requireTrackerConfig(config)).toEqual(config);
  });

  it('builds the callback URL from the public base, with or without a trailing slash', () => {
    expect(trackerCallbackUrl('https://x.supabase.co/functions/v1/api')).toBe('https://x.supabase.co/functions/v1/api/v1/internal/tracker-callback');
    expect(trackerCallbackUrl('https://x.supabase.co/functions/v1/api/')).toBe('https://x.supabase.co/functions/v1/api/v1/internal/tracker-callback');
  });
});

describe('secretMatches', () => {
  it('accepts only the exact secret', async () => {
    expect(await secretMatches('callback-secret', 'callback-secret')).toBe(true);
    for (const given of ['callback-secreT', 'callback-secret ', 'callback', '', null, undefined]) {
      expect(await secretMatches(given, 'callback-secret')).toBe(false);
    }
  });

  it('never matches an empty expected secret', async () => {
    expect(await secretMatches('', '')).toBe(false);
  });
});

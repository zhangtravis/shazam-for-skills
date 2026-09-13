import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ upload: vi.fn() }));

// upload.ts imports withRetry from ./api, which imports expo-constants (an
// Expo native module) purely to read the configured API base URL - not
// exercised by anything here, but importing it unmocked pulls in
// expo-modules-core, which reaches for RN's __DEV__ global outside a real
// app runtime. Same mock api.test.ts already needs for the same reason.
vi.mock('expo-constants', () => ({ default: { expoConfig: { extra: { apiUrl: 'http://api.test' } } } }));

vi.mock('expo-file-system', () => ({
  UploadType: { BINARY_CONTENT: 'BINARY_CONTENT' },
  File: class {
    upload = mocks.upload;
  },
}));

import { uploadFile } from './upload';

describe('uploadFile', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    mocks.upload.mockReset();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('succeeds in one attempt when the first PUT works', async () => {
    mocks.upload.mockResolvedValue({ status: 200, body: '' });
    await uploadFile('file:///still.jpg', 'https://upload.example/a', 'image/jpeg');
    expect(mocks.upload).toHaveBeenCalledOnce();
  });

  it('retries a dropped connection and succeeds once the network comes back', async () => {
    mocks.upload
      .mockRejectedValueOnce(new Error('Network connection lost'))
      .mockResolvedValueOnce({ status: 200, body: '' });

    const pending = uploadFile('file:///still.jpg', 'https://upload.example/a', 'image/jpeg');
    await vi.advanceTimersByTimeAsync(2_000);
    await expect(pending).resolves.toBeUndefined();
    expect(mocks.upload).toHaveBeenCalledTimes(2);
  });

  it('retries a 5xx from Storage - a transient outage, not a bad request', async () => {
    mocks.upload
      .mockResolvedValueOnce({ status: 503, body: 'Service Unavailable' })
      .mockResolvedValueOnce({ status: 200, body: '' });

    const pending = uploadFile('file:///still.jpg', 'https://upload.example/a', 'image/jpeg');
    await vi.advanceTimersByTimeAsync(2_000);
    await expect(pending).resolves.toBeUndefined();
    expect(mocks.upload).toHaveBeenCalledTimes(2);
  });

  it('does not retry a 4xx - a single-use signed URL that is already spent stays spent', async () => {
    mocks.upload.mockResolvedValue({ status: 403, body: 'Forbidden' });

    await expect(uploadFile('file:///still.jpg', 'https://upload.example/a', 'image/jpeg')).rejects.toThrow(/403/);
    expect(mocks.upload).toHaveBeenCalledOnce();
  });

  it('gives up after exhausting retries and surfaces the real failure', async () => {
    mocks.upload.mockResolvedValue({ status: 500, body: 'Internal Server Error' });

    const pending = uploadFile('file:///still.jpg', 'https://upload.example/a', 'image/jpeg');
    const assertion = expect(pending).rejects.toThrow(/500/);
    await vi.advanceTimersByTimeAsync(5_000);
    await assertion;
    expect(mocks.upload).toHaveBeenCalledTimes(3);
  });

  it('reports progress from 0 on a retried attempt, not carried over from the failed one', async () => {
    const progress: number[] = [];
    mocks.upload
      .mockImplementationOnce((_url: string, options: { onProgress?: (p: { bytesSent: number; totalBytes: number }) => void }) => {
        options.onProgress?.({ bytesSent: 80, totalBytes: 100 });
        return Promise.reject(new Error('dropped'));
      })
      .mockImplementationOnce((_url: string, options: { onProgress?: (p: { bytesSent: number; totalBytes: number }) => void }) => {
        options.onProgress?.({ bytesSent: 100, totalBytes: 100 });
        return Promise.resolve({ status: 200, body: '' });
      });

    const pending = uploadFile('file:///still.jpg', 'https://upload.example/a', 'image/jpeg', (fraction) => progress.push(fraction));
    await vi.advanceTimersByTimeAsync(2_000);
    await pending;
    expect(progress).toEqual([0.8, 1]);
  });
});

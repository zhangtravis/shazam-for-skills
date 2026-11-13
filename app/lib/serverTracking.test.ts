import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  createAttempt: vi.fn(),
  submitVideo: vi.fn(),
  getAttempt: vi.fn(),
  uploadAttemptVideo: vi.fn(),
}));

vi.mock('./api', () => ({ createAttempt: mocks.createAttempt, submitVideo: mocks.submitVideo, getAttempt: mocks.getAttempt }));
vi.mock('./videoUpload', () => ({ uploadAttemptVideo: mocks.uploadAttemptVideo }));
// attemptCheckpoint deletes exports through expo-file-system, which needs a native runtime.
vi.mock('./exportedClips', () => ({ deleteExportedCopy: vi.fn() }));

import { emptyCheckpoint, type AttemptCheckpoint } from './attemptCheckpoint';
import {
  MAX_TRACKING_WAIT_MS, TIMED_OUT_GRACE_MS, TRACKING_FAILED_MESSAGE, TRACKING_POLL_INTERVAL_MS, TRACKING_TIMED_OUT_MESSAGE,
  trackAttempt, type TrackingStage,
} from './serverTracking';

const SKILL = 'tennis-forehand';
const VIDEO = 'file:///Documents/attempts/clip.mov';
const UPLOAD = { uri: VIDEO, mimeType: 'video/quicktime', bytes: 20_000_000, exported: false, durationMs: 6_000 };

const view = (status: string, error: unknown = null) => ({ attemptId: 'attempt-1', skill: SKILL, status, error, extraction: status === 'analyzing' ? { id: 'extraction-1' } : null });
const timedOut = () => view('error', { reason: 'tracking_timed_out', message: 'tracking did not finish within 10 minutes' });

let clock: number;
let stages: TrackingStage[];

function run(checkpoint: AttemptCheckpoint) {
  return trackAttempt({
    checkpoint, skill: SKILL, upload: UPLOAD,
    onStage: (stage) => stages.push(stage),
    onUploadProgress: () => {},
    // A fake clock: every wait moves time forward instead of sleeping.
    sleep: async (ms) => { clock += ms; },
    now: () => clock,
  });
}

function checkpointWithSkill(): AttemptCheckpoint {
  return { ...emptyCheckpoint(VIDEO), skill: SKILL, upload: UPLOAD };
}

beforeEach(() => {
  clock = 1_000_000;
  stages = [];
  let created = 0;
  mocks.createAttempt.mockReset().mockImplementation(async () => ({ attemptId: `attempt-${++created}` }));
  mocks.uploadAttemptVideo.mockReset().mockResolvedValue(undefined);
  mocks.submitVideo.mockReset().mockResolvedValue({ status: 'tracking' });
  mocks.getAttempt.mockReset().mockResolvedValue(view('analyzing'));
});

describe('trackAttempt', () => {
  it('creates the attempt, uploads, submits and returns the tracked attempt', async () => {
    const checkpoint = checkpointWithSkill();
    await expect(run(checkpoint)).resolves.toMatchObject({ kind: 'tracked', attempt: { status: 'analyzing', extraction: { id: 'extraction-1' } } });
    expect(mocks.createAttempt).toHaveBeenCalledWith(SKILL, 'mov');
    expect(mocks.uploadAttemptVideo).toHaveBeenCalledWith('attempt-1', VIDEO, expect.any(Function));
    expect(mocks.submitVideo).toHaveBeenCalledWith('attempt-1', SKILL);
    expect(stages).toEqual(['uploading', 'tracking']);
    expect(checkpoint).toMatchObject({ attemptId: 'attempt-1', uploaded: true, submitted: true });
  });

  it('names the stored object after the file it uploads, which an export makes mp4', async () => {
    const checkpoint = checkpointWithSkill();
    await trackAttempt({ checkpoint, skill: SKILL, upload: { ...UPLOAD, uri: 'file:///tmp/X/upload.mp4', exported: true }, onStage: () => {}, onUploadProgress: () => {} });
    expect(mocks.createAttempt).toHaveBeenCalledWith(SKILL, 'mp4');
  });

  // Review focus 5: a flaky connection must never cost a second attempt row.
  it('a retry after a failed upload reuses the attempt and overwrites the object', async () => {
    mocks.uploadAttemptVideo.mockRejectedValueOnce(new Error('Network connection lost'));
    const checkpoint = checkpointWithSkill();
    await expect(run(checkpoint)).rejects.toThrow(/Network connection lost/);
    expect(checkpoint).toMatchObject({ attemptId: 'attempt-1', uploaded: false, submitted: false });

    await expect(run(checkpoint)).resolves.toMatchObject({ kind: 'tracked' });
    expect(mocks.createAttempt).toHaveBeenCalledTimes(1);
    // Both uploads go to the same attempt, each through a freshly signed
    // upsert URL for that attempt's one object (uploadAttemptVideo): the
    // second upload replaces the first's bytes, it never adds an object.
    expect(mocks.uploadAttemptVideo.mock.calls.map(([id, uri]) => [id, uri])).toEqual([['attempt-1', VIDEO], ['attempt-1', VIDEO]]);
    expect(mocks.submitVideo).toHaveBeenCalledOnce();
  });

  it('a retry after a successful upload skips straight to submit', async () => {
    mocks.submitVideo.mockRejectedValueOnce(new Error('POST /v1/attempts/attempt-1/submit-video timed out after 120000ms'));
    const checkpoint = checkpointWithSkill();
    await expect(run(checkpoint)).rejects.toThrow(/timed out/);
    expect(checkpoint).toMatchObject({ attemptId: 'attempt-1', uploaded: true, submitted: false });

    stages = [];
    await expect(run(checkpoint)).resolves.toMatchObject({ kind: 'tracked' });
    expect(mocks.uploadAttemptVideo).toHaveBeenCalledOnce();
    expect(mocks.submitVideo).toHaveBeenCalledTimes(2);
    expect(mocks.submitVideo).toHaveBeenLastCalledWith('attempt-1', SKILL);
    expect(stages).toEqual(['tracking']);
  });

  // The submit may have reached the server before the reply was lost; the
  // poll alone finds out what happened, and nothing is submitted twice.
  it('a retry after tracking started only waits for the result', async () => {
    mocks.getAttempt.mockRejectedValueOnce(new Error('GET /v1/attempts/attempt-1 -> 503: '));
    const checkpoint = checkpointWithSkill();
    await expect(run(checkpoint)).rejects.toThrow(/503/);
    expect(checkpoint).toMatchObject({ attemptId: 'attempt-1', uploaded: true, submitted: true });

    await expect(run(checkpoint)).resolves.toMatchObject({ kind: 'tracked' });
    expect(mocks.uploadAttemptVideo).toHaveBeenCalledOnce();
    expect(mocks.submitVideo).toHaveBeenCalledOnce();
  });

  it('keeps polling while the attempt is tracking', async () => {
    mocks.getAttempt
      .mockResolvedValueOnce(view('tracking'))
      .mockResolvedValueOnce(view('tracking'))
      .mockResolvedValueOnce(view('complete'));
    const started = clock;
    await expect(run(checkpointWithSkill())).resolves.toMatchObject({ kind: 'tracked', attempt: { status: 'complete' } });
    expect(mocks.getAttempt).toHaveBeenCalledTimes(3);
    expect(clock - started).toBe(2 * TRACKING_POLL_INTERVAL_MS);
  });

  it("reports the tracker's progress on every poll, null until its first report", async () => {
    const progress: Array<number | null> = [];
    mocks.getAttempt
      .mockResolvedValueOnce({ ...view('tracking'), trackingProgress: null })
      .mockResolvedValueOnce({ ...view('tracking'), trackingProgress: { stage: 'body', fraction: 0.35 } })
      .mockResolvedValueOnce({ ...view('tracking'), trackingProgress: { stage: 'objects', fraction: 0.8 } })
      .mockResolvedValueOnce(view('analyzing'));
    await trackAttempt({
      checkpoint: checkpointWithSkill(), skill: SKILL, upload: UPLOAD, onStage: () => {}, onUploadProgress: () => {},
      onTrackingProgress: (fraction) => progress.push(fraction),
      sleep: async (ms) => { clock += ms; }, now: () => clock,
    });
    // Reset as tracking starts, then each poll; the finished poll reports nothing.
    expect(progress).toEqual([null, null, 0.35, 0.8]);
  });

  it('an API without progress reporting leaves the bar waiting, not broken', async () => {
    const progress: Array<number | null> = [];
    mocks.getAttempt.mockResolvedValueOnce(view('tracking')).mockResolvedValueOnce(view('analyzing'));
    await trackAttempt({
      checkpoint: checkpointWithSkill(), skill: SKILL, upload: UPLOAD, onStage: () => {}, onUploadProgress: () => {},
      onTrackingProgress: (fraction) => progress.push(fraction),
      sleep: async (ms) => { clock += ms; }, now: () => clock,
    });
    expect(progress).toEqual([null, null]);
  });

  it("an invalid result from tracking carries the pipeline's message", async () => {
    mocks.getAttempt.mockResolvedValue(view('invalid', { valid: false, reason: 'no_stroke', message: 'Get your whole swing in frame and record it again.' }));
    await expect(run(checkpointWithSkill())).resolves.toEqual({ kind: 'invalid', message: 'Get your whole swing in frame and record it again.' });
  });

  it('falls back to its own copy for an invalid result with no message', async () => {
    mocks.getAttempt.mockResolvedValue(view('invalid', null));
    const result = await run(checkpointWithSkill());
    expect(result.kind).toBe('invalid');
    expect(result.kind !== 'tracked' && result.message).toMatch(/record/i);
  });

  // Ruling R20: the callback carries no job id, so an attempt is tracked at
  // most once. Every terminal failure is retried as a new attempt and upload.
  it.each([
    ['tracking_failed', view('error', { reason: 'tracking_failed', message: 'the tracker reported an error' })],
    ['tracking_submit_failed', view('error', { reason: 'tracking_submit_failed', message: 'the tracker did not accept the job' })],
    ['an invalid clip', view('invalid', { valid: false, message: 'Get your whole swing in frame.' })],
  ])('retries %s as a new attempt, never re-tracking the old one', async (_name, outcome) => {
    mocks.getAttempt.mockResolvedValueOnce(outcome);
    const checkpoint = checkpointWithSkill();
    const first = await run(checkpoint);
    expect(first.kind).not.toBe('tracked');
    expect(checkpoint).toMatchObject({ skill: SKILL, upload: UPLOAD, uploaded: false, submitted: false });
    expect(checkpoint.attemptId).toBeUndefined();

    await expect(run(checkpoint)).resolves.toMatchObject({ kind: 'tracked' });
    expect(mocks.createAttempt).toHaveBeenCalledTimes(2);
    expect(mocks.uploadAttemptVideo.mock.calls.map(([id]) => id)).toEqual(['attempt-1', 'attempt-2']);
    expect(mocks.submitVideo.mock.calls.map(([id]) => id)).toEqual(['attempt-1', 'attempt-2']);
  });

  it('says tracking failed, and what to do next', async () => {
    mocks.getAttempt.mockResolvedValue(view('error', { reason: 'tracking_failed', message: 'the tracker reported an error' }));
    await expect(run(checkpointWithSkill())).resolves.toEqual({ kind: 'failed', message: TRACKING_FAILED_MESSAGE });
    expect(TRACKING_FAILED_MESSAGE).toMatch(/Try again/);
  });

  // A timeout is not final: the API times an attempt out at 10 minutes, but
  // a late tracker success still revives it to `analyzing`.
  it('keeps waiting on a timed-out attempt, and uses it when a late success revives it', async () => {
    mocks.getAttempt
      .mockResolvedValueOnce(view('tracking'))
      .mockResolvedValueOnce(timedOut())
      .mockResolvedValueOnce(timedOut())
      .mockResolvedValueOnce(view('analyzing'));
    const checkpoint = checkpointWithSkill();
    await expect(run(checkpoint)).resolves.toMatchObject({ kind: 'tracked', attempt: { status: 'analyzing' } });
    expect(checkpoint.attemptId).toBe('attempt-1');
    expect(mocks.createAttempt).toHaveBeenCalledOnce();
  });

  it('gives up on a timed-out attempt once the grace window has passed, and retries as a new attempt', async () => {
    mocks.getAttempt.mockResolvedValue(timedOut());
    const checkpoint = checkpointWithSkill();
    const started = clock;
    await expect(run(checkpoint)).resolves.toEqual({ kind: 'failed', message: TRACKING_TIMED_OUT_MESSAGE });
    expect(clock - started).toBeGreaterThanOrEqual(TIMED_OUT_GRACE_MS);
    expect(clock - started).toBeLessThan(TIMED_OUT_GRACE_MS + TRACKING_POLL_INTERVAL_MS + 1);
    expect(checkpoint.attemptId).toBeUndefined();
  });

  // The grace window is measured from the first timed-out sighting, not from
  // the submit: a long but healthy tracking run must not eat into it.
  it('measures the grace window from when the timeout is first seen', async () => {
    const trackingPolls = Math.ceil((10 * 60_000) / TRACKING_POLL_INTERVAL_MS);
    for (let i = 0; i < trackingPolls; i++) mocks.getAttempt.mockResolvedValueOnce(view('tracking'));
    const gracePolls = Math.floor(TIMED_OUT_GRACE_MS / TRACKING_POLL_INTERVAL_MS) - 1;
    for (let i = 0; i < gracePolls; i++) mocks.getAttempt.mockResolvedValueOnce(timedOut());
    mocks.getAttempt.mockResolvedValueOnce(view('analyzing'));
    await expect(run(checkpointWithSkill())).resolves.toMatchObject({ kind: 'tracked' });
  });

  it('never polls forever when the server reports no outcome', async () => {
    mocks.getAttempt.mockResolvedValue(view('tracking'));
    const checkpoint = checkpointWithSkill();
    const started = clock;
    await expect(run(checkpoint)).resolves.toEqual({ kind: 'failed', message: TRACKING_TIMED_OUT_MESSAGE });
    expect(clock - started).toBeGreaterThanOrEqual(MAX_TRACKING_WAIT_MS);
    expect(clock - started).toBeLessThan(MAX_TRACKING_WAIT_MS + TRACKING_POLL_INTERVAL_MS + 1);
    expect(checkpoint.attemptId).toBeUndefined();
  });

  // 409: the attempt is no longer pending, or its video is gone. 404: the
  // attempt itself is gone. Retrying the same attempt would fail the same
  // way forever, so the next try starts a new one.
  it.each([409, 404])('starts a new attempt when the API answers %i for this one', async (status) => {
    mocks.submitVideo.mockRejectedValueOnce(Object.assign(new Error(`POST /v1/attempts/attempt-1/submit-video -> ${status}: {}`), { httpStatus: status }));
    const checkpoint = checkpointWithSkill();
    await expect(run(checkpoint)).rejects.toThrow(String(status));
    expect(checkpoint.attemptId).toBeUndefined();
    expect(checkpoint).toMatchObject({ uploaded: false, submitted: false });
  });

  // 502: the tracker refused the job and the server already marked this
  // attempt error/tracking_submit_failed (R20), so the next tap must not
  // submit on the dead id.
  it('after a 502 from submit, the next tap creates a new attempt and uploads again', async () => {
    mocks.submitVideo.mockRejectedValueOnce(Object.assign(new Error('POST /v1/attempts/attempt-1/submit-video -> 502: {}'), { httpStatus: 502 }));
    const checkpoint = checkpointWithSkill();
    await expect(run(checkpoint)).rejects.toThrow('502');
    expect(checkpoint.attemptId).toBeUndefined();
    expect(checkpoint).toMatchObject({ skill: SKILL, upload: UPLOAD, uploaded: false, submitted: false });

    await expect(run(checkpoint)).resolves.toMatchObject({ kind: 'tracked' });
    expect(mocks.createAttempt).toHaveBeenCalledTimes(2);
    expect(mocks.uploadAttemptVideo.mock.calls.map(([id]) => id)).toEqual(['attempt-1', 'attempt-2']);
    expect(mocks.submitVideo.mock.calls.map(([id]) => id)).toEqual(['attempt-1', 'attempt-2']);
  });

  // A lost reply is handled idempotently server-side; the same attempt is kept.
  it('keeps the attempt after a network error on submit', async () => {
    mocks.submitVideo.mockRejectedValueOnce(new Error('Network request failed'));
    const checkpoint = checkpointWithSkill();
    await expect(run(checkpoint)).rejects.toThrow(/Network/);
    expect(checkpoint).toMatchObject({ attemptId: 'attempt-1', uploaded: true, submitted: false });
  });

  // A rate limit or a server error is not the attempt's fault.
  it.each([429, 503])('keeps the attempt after a %i', async (status) => {
    mocks.submitVideo.mockRejectedValueOnce(Object.assign(new Error(`-> ${status}`), { httpStatus: status }));
    const checkpoint = checkpointWithSkill();
    await expect(run(checkpoint)).rejects.toThrow(String(status));
    expect(checkpoint).toMatchObject({ attemptId: 'attempt-1', uploaded: true, submitted: false });
  });
});

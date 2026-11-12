import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CALL_TRACK_COMMAND, CALL_TRACK_WAIT_SECONDS, InterruptGuard, MODAL_BILLING_COMMAND, REPO_ROOT, TrackerCallError,
  createDirectTrackerRunner, failureReason, readModalBillingUsd, type SpawnFn,
} from './trackReferencesProcess';

/** A child process double: records what it was spawned with, what it read on
 * stdin and every signal it was sent; the test decides when and how it exits. */
class FakeChild extends EventEmitter {
  readonly stdin = new PassThrough();
  readonly stdout = new PassThrough();
  readonly stderr = new PassThrough();
  readonly pid = 4242;
  readonly signals: string[] = [];
  stdinText = '';
  constructor() {
    super();
    this.stdin.on('data', (chunk) => { this.stdinText += String(chunk); });
  }
  kill(signal: string) { this.signals.push(signal); return true; }
  exit(code: number | null, { stdout = '', stderr = '' } = {}) {
    if (stdout) this.stdout.write(stdout);
    if (stderr) this.stderr.write(stderr);
    // 'close' follows the streams draining, as in Node.
    setImmediate(() => this.emit('close', code, null));
  }
}

function fakeSpawn() {
  const children: FakeChild[] = [];
  const calls: Array<{ command: string; args: string[]; options: Record<string, unknown> }> = [];
  const spawn = vi.fn((command: string, args: string[], options: Record<string, unknown>) => {
    calls.push({ command, args, options });
    const child = new FakeChild();
    children.push(child);
    return child;
  }) as unknown as SpawnFn;
  return { spawn, children, calls };
}

const REQUEST = {
  clipId: 'clip-1', videoUrl: 'https://x.supabase.co/storage/v1/object/sign/video?token=SECRET',
  tracksUploadUrl: 'https://x.supabase.co/storage/v1/object/upload/sign/t?token=SECRET', objects: [], callbackUrl: null,
};
const OK_STDOUT = JSON.stringify({ report: { clipId: 'clip-1', status: 'ok', trackerVersion: '1.0.0', gpuSeconds: 51 }, wallSeconds: 58.2 });
const tick = () => new Promise((resolve) => setImmediate(resolve));

afterEach(() => { vi.useRealTimers(); });

describe('createDirectTrackerRunner', () => {
  it('runs tracker/call_track.py through uv from the repo root, with the request on stdin and never in argv', async () => {
    const { spawn, children, calls } = fakeSpawn();
    const pending = createDirectTrackerRunner({ spawn })(REQUEST);
    await tick();
    children[0]!.exit(0, { stdout: OK_STDOUT });
    await pending;
    expect([calls[0]!.command, ...calls[0]!.args]).toEqual(['uv', 'run', '--project', 'tracker', 'python', 'tracker/call_track.py']);
    expect(CALL_TRACK_COMMAND).toEqual(['uv', 'run', '--project', 'tracker', 'python', 'tracker/call_track.py']);
    expect(calls[0]!.options).toMatchObject({ cwd: REPO_ROOT, detached: true });
    expect(REPO_ROOT).toBe(path.resolve(import.meta.dirname, '..'));
    expect(JSON.parse(children[0]!.stdinText)).toEqual(REQUEST);
    expect(calls[0]!.args.join(' ')).not.toContain('SECRET');
  });

  it('returns the report the tracker printed, including gpuSeconds', async () => {
    const { spawn, children } = fakeSpawn();
    const pending = createDirectTrackerRunner({ spawn })(REQUEST);
    await tick();
    children[0]!.exit(0, { stdout: `some modal chatter\n${OK_STDOUT}\n` });
    expect(await pending).toEqual({ report: { clipId: 'clip-1', status: 'ok', trackerVersion: '1.0.0', gpuSeconds: 51 }, wallSeconds: 58.2 });
  });

  it('treats a non-zero exit as a failed clip, with the one error line call_track.py printed', async () => {
    const { spawn, children } = fakeSpawn();
    const pending = createDirectTrackerRunner({ spawn })(REQUEST);
    await tick();
    children[0]!.exit(1, { stderr: 'objc[1]: Class AVFFrameReceiver is implemented in both...\nerror: tracking call failed (JobFailed)\n' });
    await expect(pending).rejects.toThrow(new TrackerCallError('error: tracking call failed (JobFailed)', false));
  });

  it.each([
    ['not JSON', 'nope'],
    ['another clip', JSON.stringify({ report: { clipId: 'other', status: 'ok', trackerVersion: '1', gpuSeconds: 1 }, wallSeconds: 1 })],
    ['a non-ok status', JSON.stringify({ report: { clipId: 'clip-1', status: 'error', trackerVersion: '1', gpuSeconds: 1 }, wallSeconds: 1 })],
    ['no gpuSeconds', JSON.stringify({ report: { clipId: 'clip-1', status: 'ok', trackerVersion: '1' }, wallSeconds: 1 })],
  ])('refuses a success exit whose report is %s', async (_case, stdout) => {
    const { spawn, children } = fakeSpawn();
    const pending = createDirectTrackerRunner({ spawn })(REQUEST);
    await tick();
    children[0]!.exit(0, { stdout });
    await expect(pending).rejects.toThrow(TrackerCallError);
  });

  it('surfaces a missing uv as a failed clip instead of hanging', async () => {
    const { spawn, children } = fakeSpawn();
    const pending = createDirectTrackerRunner({ spawn })(REQUEST);
    await tick();
    children[0]!.emit('error', Object.assign(new Error('spawn uv ENOENT'), { code: 'ENOENT' }));
    await expect(pending).rejects.toThrow(/ENOENT/);
  });

  it('forwards an interrupt to the tracker exactly once, so call_track.py cancels the Modal call once', async () => {
    const signals = new EventEmitter();
    const guard = new InterruptGuard(signals as never, () => {}).install();
    const { spawn, children } = fakeSpawn();
    const pending = createDirectTrackerRunner({ spawn, guard })(REQUEST);
    await tick();
    signals.emit('SIGINT', 'SIGINT');
    signals.emit('SIGTERM', 'SIGTERM'); // a second signal (npm/tsx relaying) must not interrupt the cancel
    expect(children[0]!.signals).toEqual(['SIGTERM']);
    children[0]!.exit(1, { stderr: 'error: interrupted (Terminated); the Modal call was cancelled\n' });
    const error = await pending.catch((caught) => caught);
    expect(error).toBeInstanceOf(TrackerCallError);
    expect(error).toMatchObject({ interrupted: true });
    expect(error.message).toContain('the Modal call was cancelled');
    guard.dispose();
    expect(signals.listenerCount('SIGINT')).toBe(0);
  });

  it('starts no tracker call once interrupted', async () => {
    const signals = new EventEmitter();
    const guard = new InterruptGuard(signals as never, () => {}).install();
    signals.emit('SIGTERM', 'SIGTERM');
    const { spawn } = fakeSpawn();
    await expect(createDirectTrackerRunner({ spawn, guard })(REQUEST)).rejects.toMatchObject({ interrupted: true });
    expect(spawn).not.toHaveBeenCalled();
    guard.dispose();
  });

  it('terminates a call that outlives its backstop, then kills its process group if SIGTERM is ignored', async () => {
    vi.useFakeTimers();
    const killGroup = vi.fn();
    const { spawn, children } = fakeSpawn();
    const pending = createDirectTrackerRunner({ spawn, backstopMs: 1000, killGraceMs: 500, killGroup })(REQUEST);
    const outcome = pending.catch((caught) => caught);
    await vi.advanceTimersByTimeAsync(1000);
    expect(children[0]!.signals).toEqual(['SIGTERM']);
    expect(killGroup).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(500);
    expect(killGroup).toHaveBeenCalledWith(4242, 'SIGKILL');
    vi.useRealTimers();
    children[0]!.exit(null);
    expect((await outcome).message).toMatch(/no exit within 1 s/);
  });
});

describe('CALL_TRACK_WAIT_SECONDS', () => {
  it('mirrors call_track.py\'s own bound: the server timeout plus its grace', () => {
    const callTrack = readFileSync(path.join(REPO_ROOT, 'tracker', 'call_track.py'), 'utf8');
    const modalApp = readFileSync(path.join(REPO_ROOT, 'tracker', 'modal_app.py'), 'utf8');
    const grace = Number(/^WAIT_GRACE_SECONDS = (\d+)/m.exec(callTrack)?.[1]);
    const server = Number(/^TRACK_TIMEOUT_SECONDS = (\d+)/m.exec(modalApp)?.[1]);
    expect(CALL_TRACK_WAIT_SECONDS).toBe(server + grace);
  });
});

describe('failureReason', () => {
  it('never repeats a signed URL', () => {
    expect(failureReason({ code: 1, signal: null, stderr: 'boom https://x.supabase.co/a?token=SECRET\n' })).toBe('boom [URL redacted]');
  });

  it('names the exit when nothing was printed', () => {
    expect(failureReason({ code: 3, signal: null, stderr: '' })).toBe('exit code 3');
  });
});

describe('readModalBillingUsd', () => {
  it('reads this month\'s metered cost with `modal billing summary --json`', async () => {
    const { spawn, children, calls } = fakeSpawn();
    const pending = readModalBillingUsd({ spawn });
    await tick();
    children[0]!.exit(0, { stdout: '{\n  "metered_cost": "0.16069315",\n  "billed_cost": "0"\n}\n' });
    expect(await pending).toEqual({ meteredUsd: 0.16069315 });
    expect([calls[0]!.command, ...calls[0]!.args]).toEqual([...MODAL_BILLING_COMMAND]);
    expect(MODAL_BILLING_COMMAND).toEqual(['uv', 'run', '--project', 'tracker', 'modal', 'billing', 'summary', '--json']);
  });

  it('reports why it could not read billing instead of throwing', async () => {
    const { spawn, children } = fakeSpawn();
    const pending = readModalBillingUsd({ spawn });
    await tick();
    children[0]!.exit(1, { stderr: 'Error: Token missing. Run modal setup\n' });
    expect(await pending).toEqual({ error: 'Error: Token missing. Run modal setup' });
  });
});

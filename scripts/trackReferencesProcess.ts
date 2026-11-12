// The child processes `track-references` runs: one direct call of the
// deployed tracker per clip (tracker/call_track.py), and an optional read of
// Modal's billing. Kept apart from the run logic so the process plumbing -
// stdin, exit codes, signals, the backstop - is tested against a fake child
// and no test can reach Modal.
import { spawn as nodeSpawn } from 'node:child_process';
import type { EventEmitter } from 'node:events';
import path from 'node:path';
import type { Readable, Writable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import type { SkillDefinition } from 'pipeline';

export const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** The deployed `track` function, called directly as the workspace member
 * `modal` is logged in as - no HTTP submit endpoint, no submit token. It
 * waits at most 960 s, cancels the call (terminating its container) on a
 * timeout, Ctrl-C or SIGTERM, prints one JSON report line on success and one
 * `error: ...` line on failure (tracker/README.md, `call_track.py`). */
export const CALL_TRACK_COMMAND = ['uv', 'run', '--project', 'tracker', 'python', 'tracker/call_track.py'] as const;
/** This billing cycle's usage. An API read: no GPU, no container. */
export const MODAL_BILLING_COMMAND = ['uv', 'run', '--project', 'tracker', 'modal', 'billing', 'summary', '--json'] as const;

/** tracker/call_track.py's own bound (WAIT_TIMEOUT_SECONDS: the server's 900 s
 * plus 60 s). Mirrored here for the cost preview's worst case. */
export const CALL_TRACK_WAIT_SECONDS = 960;
/** Ours sits above call_track.py's, so its own timeout - which cancels the
 * Modal call - always fires first. This one only catches a child that hangs
 * outside that wait (a stuck `uv` sync or Modal lookup), which bills nothing. */
const CALL_TRACK_BACKSTOP_MS = (CALL_TRACK_WAIT_SECONDS + 300) * 1000;
const BILLING_TIMEOUT_MS = 60_000;
/** After SIGTERM, how long call_track.py gets to cancel before its process
 * group is killed outright. SIGKILL skips the cancel, but the server's 900 s
 * timeout still bounds what that call can bill. */
const KILL_GRACE_MS = 120_000;
/** Enough of either stream for the last lines, without holding a runaway log. */
const MAX_CAPTURE_CHARS = 64_000;
const MAX_REASON_CHARS = 300;

/** The camelCase TrackRequest the tracker validates (tracker/src/tracker/service.py). */
export interface TrackRequest {
  clipId: string;
  videoUrl: string;
  tracksUploadUrl: string;
  objects: NonNullable<SkillDefinition['tracking']>['objects'];
  /** Always null here: the report comes back as call_track.py's output. */
  callbackUrl: null;
}

export interface TrackCallResult {
  report: { clipId: string; status: 'ok'; trackerVersion: string; gpuSeconds: number };
  wallSeconds: number;
}

/** One tracker call per clip; injected so tests never call Modal. */
export type TrackerRunner = (request: TrackRequest) => Promise<TrackCallResult>;

export class TrackerCallError extends Error {
  constructor(message: string, readonly interrupted: boolean) {
    super(message);
    this.name = 'TrackerCallError';
  }
}

export interface SpawnedChild extends EventEmitter {
  readonly stdin: Writable;
  readonly stdout: Readable;
  readonly stderr: Readable;
  readonly pid?: number;
  kill(signal: NodeJS.Signals): boolean;
}
export type SpawnFn = (command: string, args: string[], options: { cwd: string; detached: boolean; stdio: ['pipe', 'pipe', 'pipe'] }) => SpawnedChild;

type SignalSource = Pick<NodeJS.Process, 'on' | 'off'>;
const STOP_SIGNALS: NodeJS.Signals[] = ['SIGINT', 'SIGTERM', 'SIGHUP'];

/**
 * Turns Ctrl-C, SIGTERM or a closed terminal into ONE cancellation of the
 * running tracker call, and stops any further clip from starting.
 *
 * Each call runs in its own process group (`detached`), so a terminal Ctrl-C
 * reaches only this process, never call_track.py directly. This process then
 * sends the child exactly one SIGTERM, which `uv run` forwards (verified with
 * uv 0.11.11). Exactly one matters: call_track.py cancels inside its exception
 * handler, and a second signal landing there would interrupt the cancel and
 * leave the GPU container running.
 */
export class InterruptGuard {
  interrupted = false;
  private readonly listeners = new Set<() => void>();
  private readonly onSignal = (signal: NodeJS.Signals) => {
    if (this.interrupted) {
      this.log(`${signal}: already stopping - waiting for the running tracker call to cancel.`);
      return;
    }
    this.interrupted = true;
    this.log(`${signal}: stopping. The running tracker call is being cancelled; no further clip will start.`);
    for (const listener of this.listeners) listener();
  };

  constructor(private readonly source: SignalSource = process, private readonly log: (line: string) => void = console.error) {}

  install(): this {
    for (const signal of STOP_SIGNALS) this.source.on(signal, this.onSignal);
    return this;
  }

  dispose(): void {
    for (const signal of STOP_SIGNALS) this.source.off(signal, this.onSignal);
  }

  /** Calls `listener` on the first stop signal; returns the unregister. */
  register(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
}

interface RunOptions {
  input?: string;
  spawn?: SpawnFn;
  guard?: InterruptGuard;
  backstopMs: number;
  killGraceMs?: number;
  killGroup?: (pid: number, signal: NodeJS.Signals) => void;
}
interface RunResult { code: number | null; signal: NodeJS.Signals | null; stdout: string; stderr: string; timedOut: boolean; interrupted: boolean }

const killProcessGroup = (pid: number, signal: NodeJS.Signals) => process.kill(-pid, signal);

function runCommand(argv: readonly string[], options: RunOptions): Promise<RunResult> {
  const spawn = options.spawn ?? (nodeSpawn as unknown as SpawnFn);
  return new Promise((resolve, reject) => {
    const child = spawn(argv[0]!, argv.slice(1), { cwd: REPO_ROOT, detached: true, stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let interrupted = false;
    let hardKill: NodeJS.Timeout | undefined;
    const terminate = () => {
      if (hardKill) return; // one SIGTERM per child, however many reasons arrive
      child.kill('SIGTERM');
      hardKill = setTimeout(() => {
        try {
          if (child.pid) (options.killGroup ?? killProcessGroup)(child.pid, 'SIGKILL');
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ESRCH') console.error(`could not kill the tracker process group: ${String(error)}`);
        }
      }, options.killGraceMs ?? KILL_GRACE_MS);
    };
    const backstop = setTimeout(() => { timedOut = true; terminate(); }, options.backstopMs);
    const unregister = options.guard?.register(() => { interrupted = true; terminate(); });
    const finish = () => { clearTimeout(backstop); clearTimeout(hardKill); unregister?.(); };
    child.stdout.on('data', (chunk) => { stdout = (stdout + String(chunk)).slice(-MAX_CAPTURE_CHARS); });
    child.stderr.on('data', (chunk) => { stderr = (stderr + String(chunk)).slice(-MAX_CAPTURE_CHARS); });
    child.on('error', (error) => { finish(); reject(error); });
    child.on('close', (code: number | null, signal: NodeJS.Signals | null) => {
      finish();
      resolve({ code, signal, stdout, stderr, timedOut, interrupted });
    });
    // A child that dies before reading stdin makes this write fail with EPIPE.
    // Its exit code and stderr are the real failure and arrive via 'close'.
    child.stdin.on('error', () => {});
    child.stdin.end(options.input ?? '');
  });
}

/** The line a failed child printed to explain itself - call_track.py's single
 * `error: ...` line, not the native-library warnings around it - with any URL
 * removed, since a signed URL is a credential. */
export function failureReason(result: { code: number | null; signal: NodeJS.Signals | null; stderr: string }): string {
  const lines = result.stderr.split('\n').map((line) => line.trim()).filter(Boolean);
  const line = [...lines].reverse().find((candidate) => candidate.startsWith('error:')) ?? lines.at(-1);
  if (!line) return result.signal ? `killed by ${result.signal}` : `exit code ${result.code}`;
  return line.replace(/https?:\/\/\S+/g, '[URL redacted]').slice(0, MAX_REASON_CHARS);
}

function parseCallTrackOutput(stdout: string, clipId: string): TrackCallResult {
  const last = stdout.trim().split('\n').at(-1) ?? '';
  let parsed: unknown;
  try { parsed = JSON.parse(last); } catch { throw new TrackerCallError('call_track.py exited 0 but printed no JSON report', false); }
  const { report, wallSeconds } = (parsed ?? {}) as { report?: Record<string, unknown>; wallSeconds?: unknown };
  const valid = report?.clipId === clipId && report.status === 'ok'
    && typeof report.trackerVersion === 'string' && report.trackerVersion.length > 0
    && typeof report.gpuSeconds === 'number' && Number.isFinite(report.gpuSeconds)
    && typeof wallSeconds === 'number' && Number.isFinite(wallSeconds);
  if (!valid) throw new TrackerCallError(`call_track.py exited 0 with an unusable report for clip ${clipId}`, false);
  return { report: report as TrackCallResult['report'], wallSeconds: wallSeconds as number };
}

/** The real runner: one `call_track.py` child per clip. */
export function createDirectTrackerRunner(options: Omit<RunOptions, 'input' | 'backstopMs'> & { backstopMs?: number } = {}): TrackerRunner {
  const backstopMs = options.backstopMs ?? CALL_TRACK_BACKSTOP_MS;
  return async (request) => {
    if (options.guard?.interrupted) throw new TrackerCallError('not started: the run was interrupted', true);
    const result = await runCommand(CALL_TRACK_COMMAND, { ...options, backstopMs, input: JSON.stringify(request) });
    if (result.interrupted) throw new TrackerCallError(`interrupted: ${failureReason(result)}`, true);
    if (result.timedOut) throw new TrackerCallError(`no exit within ${backstopMs / 1000} s, terminated: ${failureReason(result)}`, false);
    if (result.code !== 0) throw new TrackerCallError(failureReason(result), false);
    return parseCallTrackOutput(result.stdout, request.clipId);
  };
}

/** This billing cycle's metered Modal cost, or why it could not be read.
 * Never throws: the preview tells the operator to check by hand instead. */
export async function readModalBillingUsd(options: { spawn?: SpawnFn } = {}): Promise<{ meteredUsd: number } | { error: string }> {
  try {
    const result = await runCommand(MODAL_BILLING_COMMAND, { spawn: options.spawn, backstopMs: BILLING_TIMEOUT_MS, killGraceMs: 5000 });
    if (result.timedOut) return { error: `no answer within ${BILLING_TIMEOUT_MS / 1000} s` };
    if (result.code !== 0) return { error: failureReason(result) };
    const json = result.stdout.slice(result.stdout.indexOf('{'), result.stdout.lastIndexOf('}') + 1);
    const metered = Number((JSON.parse(json) as { metered_cost?: unknown }).metered_cost);
    return Number.isFinite(metered) ? { meteredUsd: metered } : { error: 'its output had no metered_cost' };
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
}

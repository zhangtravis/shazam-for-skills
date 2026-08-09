import fs from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// execFile is mocked at the CALLBACK level, not as an already-promisified
// function, because pythonExtraction.ts does `promisify(execFile)` at module
// scope - the mock has to be something promisify can legitimately wrap.
// Calling back with an object (rather than separate stdout/stderr args) is
// what makes `const { stderr } = await execFileAsync(...)` resolve, since a
// hand-rolled mock has no util.promisify.custom symbol the way real
// execFile does.
const execFileMock = vi.fn();
vi.mock('node:child_process', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  execFile: (file: string, args: string[], opts: unknown, cb: (err: unknown, res?: unknown) => void) =>
    execFileMock(file, args, opts, cb),
}));

// Only the venv-presence probe is faked - every other existsSync (the video
// file, the --out JSON) stays real, so these tests exercise the actual file
// write, read, and cleanup rather than stubbing them out.
let venvPresent = true;
vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  return {
    ...actual,
    default: {
      ...actual,
      existsSync: (p: string) =>
        String(p).includes('extractor/.venv/bin/python') ? venvPresent : actual.existsSync(p),
    },
  };
});

// Static import, not `await import()`: vi.mock calls are hoisted above it,
// and the two mock factories only read `venvPresent`/`execFileMock` from
// inside functions that run during a test, never at factory-evaluation
// time - so there is no temporal-dead-zone hazard to dodge here.
import { extractClipLandmarks, isExtractorInstalled, ExtractorNotInstalledError } from '../pythonExtraction';

/** extract_poses.py's real output shape: an undetected frame carries no
 * landmark keys at all - not nulls, not empty lists. */
const EXTRACTOR_JSON = {
  width: 720,
  height: 1280,
  fps: 30,
  frameCount: 3,
  results: [
    { frameIdx: 0, timestampMs: 0, detected: true, image: [[0.1, 0.2, 0.3, 0.9]], world: [[0.1, 0.2, 0.3]] },
    { frameIdx: 1, timestampMs: 33, detected: false },
    { frameIdx: 2, timestampMs: 67, detected: true, image: [[0.4, 0.5, 0.6, 0.8]], world: [[0.4, 0.5, 0.6]] },
  ],
};

/** Stands in for the extractor: writes the JSON where --out says, and
 * reports its summary on stderr, exactly as the real script does. */
function extractorSucceeds(json: unknown = EXTRACTOR_JSON, stderr = '2/3 frames detected (720x1280 @ 30.000fps)') {
  execFileMock.mockImplementation((_file, args: string[], _opts, cb) => {
    const outPath = args[args.indexOf('--out') + 1];
    fs.writeFileSync(outPath, JSON.stringify(json));
    cb(null, { stdout: `${outPath}\n`, stderr });
  });
}

function extractorFails(stderr: string) {
  execFileMock.mockImplementation((_file, _args, _opts, cb) => {
    const err = Object.assign(new Error('Command failed'), { stderr, code: 1 });
    cb(err);
  });
}

/** The --out path this call was given, so a test can assert it was cleaned up. */
function outPathFromLastCall(): string {
  const args = execFileMock.mock.calls.at(-1)![1] as string[];
  return args[args.indexOf('--out') + 1];
}

let videoPath: string;
beforeEach(() => {
  venvPresent = true;
  execFileMock.mockReset();
  videoPath = `${fs.mkdtempSync('/tmp/shazam-test-')}/clip.mov`;
  fs.writeFileSync(videoPath, 'not-really-a-video');
});
afterEach(() => fs.rmSync(videoPath, { force: true }));

describe('extractClipLandmarks', () => {
  it('maps the extractor JSON into FrameLandmarks[], preserving dimensions and the decoded frame count', async () => {
    extractorSucceeds();

    const result = await extractClipLandmarks(videoPath);

    expect(result.width).toBe(720);
    expect(result.height).toBe(1280);
    expect(result.fps).toBe(30);
    expect(result.frameCount).toBe(3);
    expect(result.frames).toHaveLength(3);
    expect(result.frames[0]).toEqual({
      frameIdx: 0, timestampMs: 0, detected: true,
      image: [[0.1, 0.2, 0.3, 0.9]], world: [[0.1, 0.2, 0.3]],
    });
  });

  it('represents an undetected frame as detected:false with absent landmarks, keeping frames contiguous', async () => {
    extractorSucceeds();

    const { frames } = await extractClipLandmarks(videoPath);

    // Contiguity matters more than it looks: pipeline/ indexes phases by
    // POSITION, so dropping an undetected frame would silently reassign
    // every later frame's identity.
    expect(frames.map((f) => f.frameIdx)).toEqual([0, 1, 2]);
    expect(frames[1].detected).toBe(false);
    expect(frames[1].image).toBeUndefined();
    expect(frames[1].world).toBeUndefined();
  });

  it('reads landmarks from the --out file, never from stdout', async () => {
    extractorSucceeds();

    await extractClipLandmarks(videoPath);

    // execFile truncates stdout at its maxBuffer AND REPORTS SUCCESS, so a
    // multi-MB 4K extraction read off stdout would fail silently. --out is
    // the only safe channel - see extractor/README.md.
    expect(execFileMock.mock.calls[0][1]).toContain('--out');
  });

  it('passes an explicit fps through as --fps so timestamps use ffprobe, not OpenCV', async () => {
    extractorSucceeds();

    await extractClipLandmarks(videoPath, { fps: 23.976 });

    const args = execFileMock.mock.calls[0][1] as string[];
    expect(args[args.indexOf('--fps') + 1]).toBe('23.976');
  });

  it('omits --fps entirely when none is given, leaving the container rate authoritative', async () => {
    extractorSucceeds();

    await extractClipLandmarks(videoPath);

    expect(execFileMock.mock.calls[0][1]).not.toContain('--fps');
  });

  it('reports the extractor\'s detection summary through onDiagnostic', async () => {
    extractorSucceeds();
    const onDiagnostic = vi.fn();

    await extractClipLandmarks(videoPath, { onDiagnostic });

    expect(onDiagnostic).toHaveBeenCalledWith('2/3 frames detected (720x1280 @ 30.000fps)');
  });

  it('surfaces the extractor\'s own stderr on a non-zero exit, not just "exit 1"', async () => {
    // extract_poses.py prints a clean actionable line for the common
    // failures rather than a traceback; swallowing it would waste that.
    extractorFails('error: pose model not found at scripts/models/pose_landmarker_full.task - run `npm run fetch-model`');

    await expect(extractClipLandmarks(videoPath)).rejects.toThrow(/pose model not found/);
  });

  it('deletes the intermediate JSON after a successful extraction', async () => {
    extractorSucceeds();

    await extractClipLandmarks(videoPath);

    expect(fs.existsSync(outPathFromLastCall())).toBe(false);
  });

  it('deletes the intermediate JSON even when the extractor fails', async () => {
    // The finally block, not the happy path - a worker looping over clips
    // would otherwise accumulate a multi-MB orphan per failure.
    execFileMock.mockImplementation((_file, args: string[], _opts, cb) => {
      const outPath = args[args.indexOf('--out') + 1];
      fs.writeFileSync(outPath, '{"partial":');
      cb(Object.assign(new Error('Command failed'), { stderr: 'boom', code: 1 }));
    });

    await expect(extractClipLandmarks(videoPath)).rejects.toThrow();
    expect(fs.existsSync(outPathFromLastCall())).toBe(false);
  });

  it('gives every concurrent call its own --out path', async () => {
    extractorSucceeds();

    await Promise.all([extractClipLandmarks(videoPath), extractClipLandmarks(videoPath)]);

    const [first, second] = execFileMock.mock.calls.map((c) => {
      const args = c[1] as string[];
      return args[args.indexOf('--out') + 1];
    });
    expect(first).not.toBe(second);
  });

  it('throws ExtractorNotInstalledError with setup steps when the venv is missing', async () => {
    venvPresent = false;

    await expect(extractClipLandmarks(videoPath)).rejects.toThrow(ExtractorNotInstalledError);
    await expect(extractClipLandmarks(videoPath)).rejects.toThrow(/uv venv --python 3\.12/);
    expect(execFileMock).not.toHaveBeenCalled();
  });

  it('fails clearly on a missing video rather than handing a bad path to Python', async () => {
    extractorSucceeds();

    await expect(extractClipLandmarks('/tmp/definitely-not-here.mov')).rejects.toThrow(/no such video/);
    expect(execFileMock).not.toHaveBeenCalled();
  });
});

describe('isExtractorInstalled', () => {
  it('tracks whether the venv interpreter exists', () => {
    venvPresent = true;
    expect(isExtractorInstalled()).toBe(true);
    venvPresent = false;
    expect(isExtractorInstalled()).toBe(false);
  });
});

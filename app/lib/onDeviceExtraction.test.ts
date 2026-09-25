import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { FrameLandmarks, LateralityConfig, Phases } from 'pipeline';
import { analyzeAttempt } from 'pipeline';

// The native module is an Expo Native Module (`requireNativeModule`), which
// does not exist off-device - mocked with a factory so importing the module
// under test never loads it at all.
vi.mock('../modules/pose-extractor/src/PoseExtractorModule', () => ({
  default: { extractStills: vi.fn(), extract: vi.fn(), extractMulti: vi.fn(), probeFps: vi.fn(), bundledModelPath: vi.fn(), addListener: vi.fn() },
}));

// Only analyzeAttempt is stubbed: these tests are about WHAT gets handed to
// it, not what it computes - the math has its own 237-test suite.
vi.mock('pipeline', async (importOriginal) => ({ ...(await importOriginal<object>()), analyzeAttempt: vi.fn() }));

import PoseExtractor from '../modules/pose-extractor/src/PoseExtractorModule';
import type { ReferenceBand } from './api';
import { appUpdateRequiredMessage, isAppUpdateRequired } from './appUpdateRequired';
import { analyzeOnDevice, extractPhaseStills } from './onDeviceExtraction';

const GOLF_PHASES: Phases = { address: 0, top: 12, impact: 24, finish: 36 };
const BASKETBALL_PHASES: Phases = { setup: 0, dip: 6, release: 12, followThrough: 18 };

// The whole point of ADR 0015's follow-up: the app used to call
// analyzeAttempt with `undefined` for the skill, which silently falls back to
// pipeline's PROTECTED_TEST_DEFAULT_* arrays - basketball's signals, phases
// and metrics. A golf swing analyzed that way is measured as a free throw.
type ProgressListener = (event: { videoPath: string; fraction: number }) => void;
let progressListener: ProgressListener | undefined;
const removeListener = vi.fn();

describe('analyzeOnDevice', () => {
  // Real vocabulary (fn/strategy names this pipeline has): analyzeOnDevice
  // checks the definition against the bundled pipeline before extracting.
  const GOLF_DEFINITION = {
    frameSignals: [{ name: 'handHeight', fn: 'wristCenterHeightImage' }],
    phases: ['address', 'top', 'impact', 'finish'].map((name) => ({ name, strategy: 'initial_plateau' })),
    metrics: [{ name: 'headSway' }],
    validity: undefined,
  } as never;
  const LATERALITY: LateralityConfig = { model: 'stance_handedness', limbSet: 'arms', signal: 'excursion', landmark: 'wrist' };
  const BAND: ReferenceBand = { id: 'band-1', skill: 'golf-iron-swing', metrics: {} as ReferenceBand['metrics'] };

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(PoseExtractor.bundledModelPath).mockReturnValue('file:///model.task');
    vi.mocked(PoseExtractor.probeFps).mockResolvedValue(30);
    vi.mocked(PoseExtractor.extract).mockResolvedValue(JSON.stringify({ results: [{ frameIdx: 0, timestampMs: 0, detected: true }] }));
    vi.mocked(analyzeAttempt).mockReturnValue({ valid: false, validity: { valid: false } } as never);
    progressListener = undefined;
    removeListener.mockReset();
    vi.mocked(PoseExtractor.addListener).mockImplementation(((_name: string, listener: ProgressListener) => {
      progressListener = listener;
      return { remove: removeListener };
    }) as never);
  });

  it('works with the original four-argument binary, without multi-person support', async () => {
    const multi = PoseExtractor.extractMulti;
    Object.assign(PoseExtractor, { extractMulti: undefined });
    try {
      await expect(analyzeOnDevice('file:///swing.mov', BAND, LATERALITY, GOLF_DEFINITION)).resolves.toBeDefined();
      expect(PoseExtractor.extract).toHaveBeenCalledWith('file:///swing.mov', 'file:///model.task', 30, 'cpu');
    } finally {
      Object.assign(PoseExtractor, { extractMulti: multi });
    }
  });

  it('uses the smoothed single-person extraction path for phone attempts', async () => {
    await analyzeOnDevice('file:///swing.mov', BAND, LATERALITY, GOLF_DEFINITION);
    expect(PoseExtractor.extract).toHaveBeenCalledWith('file:///swing.mov', 'file:///model.task', 30, 'cpu');
    expect(PoseExtractor.extractMulti).not.toHaveBeenCalled();
  });

  it("hands the skill it was given straight to analyzeAttempt, so golf is measured as golf", async () => {
    await analyzeOnDevice('file:///swing.mov', BAND, LATERALITY, GOLF_DEFINITION);

    expect(analyzeAttempt).toHaveBeenCalledWith(
      [{ frameIdx: 0, timestampMs: 0, detected: true }],
      BAND.metrics,
      LATERALITY,
      GOLF_DEFINITION,
    );
  });

  // The server re-derives from what it receives and stores it; analyzing the
  // same quantized numbers here keeps phone and server in agreement.
  it('quantizes the landmarks before analyzing and returning them', async () => {
    vi.mocked(PoseExtractor.extract).mockResolvedValue(JSON.stringify({
      results: [{ frameIdx: 0, timestampMs: 0, detected: true, image: [[0.4761158525943756, 0.3124930262565613, -0.24232466518878937, 0.9994003772735596]], world: [[0.123456789, -0.987654321, 0.5]] }],
    }));
    const quantized = [{ frameIdx: 0, timestampMs: 0, detected: true, image: [[0.4761, 0.3125, -0.2423, 0.9994]], world: [[0.1235, -0.9877, 0.5]] }];

    const result = await analyzeOnDevice('file:///swing.mov', BAND, LATERALITY, GOLF_DEFINITION);

    expect(result.frames).toEqual(quantized);
    expect(vi.mocked(analyzeAttempt).mock.calls[0]![0]).toEqual(quantized);
  });

  // Belt and braces on top of the required parameter: the type stops a call
  // site omitting it, this stops a SERVER that doesn't serve `definition`
  // from putting golf back on basketball's defaults without anyone noticing.
  it('refuses to analyze with no skill definition rather than falling back to basketball', async () => {
    await expect(analyzeOnDevice('file:///swing.mov', BAND, LATERALITY, undefined as never)).rejects.toThrow(
      /no skill definition/,
    );
    expect(analyzeAttempt).not.toHaveBeenCalled();
  });
  // 2026-09-15: the API was redeployed with tennis skills naming a
  // measurement newer than every installed build, and each tennis upload
  // failed only after a full extraction, with "unknown measurement
  // function". The check runs before extraction and says to update the app.
  it('refuses a skill this build cannot analyze before extracting anything, and says to update the app', async () => {
    const newerDefinition = {
      ...(GOLF_DEFINITION as object),
      frameSignals: [{ name: 'contactHeight', fn: 'wristHeightAboveRacketTorso' }],
    } as never;

    const failure = await analyzeOnDevice('file:///stroke.mov', BAND, LATERALITY, newerDefinition).catch((err: unknown) => err);

    expect(isAppUpdateRequired(failure)).toBe(true);
    expect((failure as Error).message).toContain('frameSignals["contactHeight"].fn "wristHeightAboveRacketTorso"');
    expect(appUpdateRequiredMessage(failure)).toMatch(/update the app/i);
    expect(PoseExtractor.extractMulti).not.toHaveBeenCalled();
    expect(analyzeAttempt).not.toHaveBeenCalled();
  });

  it('gives no update message for an ordinary failure, so the caller keeps its own copy', async () => {
    vi.mocked(PoseExtractor.extract).mockRejectedValue(new Error('decode failed'));

    const failure = await analyzeOnDevice('file:///swing.mov', BAND, LATERALITY, GOLF_DEFINITION).catch((err: unknown) => err);

    expect(isAppUpdateRequired(failure)).toBe(false);
    expect(appUpdateRequiredMessage(failure)).toBeNull();
    expect(appUpdateRequiredMessage('not even an Error')).toBeNull();
  });

  // The record screen's analyzing bar is filled from these events. Forwarded
  // while extract runs, for this clip only.
  it('forwards native extraction progress for this clip to onProgress', async () => {
    const onProgress = vi.fn();
    vi.mocked(PoseExtractor.extract).mockImplementation(async () => {
      progressListener!({ videoPath: 'file:///swing.mov', fraction: 0.25 });
      progressListener!({ videoPath: 'file:///other.mov', fraction: 0.9 });
      progressListener!({ videoPath: 'file:///swing.mov', fraction: 1 });
      return JSON.stringify({ results: [] });
    });

    await analyzeOnDevice('file:///swing.mov', BAND, LATERALITY, GOLF_DEFINITION, onProgress);

    expect(PoseExtractor.addListener).toHaveBeenCalledWith('onExtractProgress', expect.any(Function));
    expect(onProgress.mock.calls).toEqual([[0.25], [1]]);
    expect(removeListener).toHaveBeenCalledOnce();
  });

  it('removes its progress listener when extraction fails, so it cannot fire into a later attempt', async () => {
    vi.mocked(PoseExtractor.extract).mockRejectedValue(new Error('decode failed'));

    await expect(analyzeOnDevice('file:///swing.mov', BAND, LATERALITY, GOLF_DEFINITION, vi.fn())).rejects.toThrow('decode failed');

    expect(removeListener).toHaveBeenCalledOnce();
  });

  it('warns when a native build predates progress events, since a JS reload cannot fix the empty bar', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    await analyzeOnDevice('file:///swing.mov', BAND, LATERALITY, GOLF_DEFINITION, vi.fn());

    expect(warn).toHaveBeenCalledWith(expect.stringContaining('rebuild with EAS'));
    warn.mockRestore();
  });

  it('still works with no onProgress callback', async () => {
    vi.mocked(PoseExtractor.extract).mockImplementation(async () => {
      progressListener!({ videoPath: 'file:///swing.mov', fraction: 1 });
      return JSON.stringify({ results: [] });
    });

    await expect(analyzeOnDevice('file:///swing.mov', BAND, LATERALITY, GOLF_DEFINITION)).resolves.toBeDefined();
  });
});

describe('extractPhaseStills', () => {
  beforeEach(() => {
    vi.mocked(PoseExtractor.extractStills).mockReset();
  });

  /** A 30fps clip as every extractor writes it: whole-millisecond timestamps,
   * so the gaps alternate 33, 34, 33 - which is exactly why deriving the
   * instant from an inferred fps (1000/33 = 30.303) drifts. */
  const framesAt30fps = (count: number): FrameLandmarks[] =>
    Array.from({ length: count }, (_, i) => ({
      frameIdx: i, timestampMs: Math.round((i / 30) * 1000), detected: true, image: [], world: [],
    })) as unknown as FrameLandmarks[];

  // The regression this pairing exists for: a still grabbed at
  // `frame / inferredFps` sat up to two frames ahead of the skeleton drawn
  // on it on a real 30fps attempt - the legs lined up and the arms did not
  // (2026-09-15). The frame's own timestamp does not drift, whatever the
  // clip's real frame rate is.
  it("grabs each still at that phase frame's own timestamp, half a frame in", async () => {
    vi.mocked(PoseExtractor.extractStills).mockResolvedValue([
      'file:///a.jpg', 'file:///b.jpg', 'file:///c.jpg', 'file:///d.jpg',
    ]);

    const stills = await extractPhaseStills('file:///swing.mov', framesAt30fps(200), GOLF_PHASES);

    // Frames 0/12/24/36 are timestamped 0/400/800/1200; +16.5ms lands inside
    // each frame's own display window instead of on its leading edge.
    expect(PoseExtractor.extractStills).toHaveBeenCalledWith('file:///swing.mov', [16.5, 416.5, 816.5, 1216.5]);
    expect(stills).toEqual({
      address: 'file:///a.jpg',
      top: 'file:///b.jpg',
      impact: 'file:///c.jpg',
      finish: 'file:///d.jpg',
    });
  });

  it("does not drift with the frame index the way frame/inferredFps did", async () => {
    vi.mocked(PoseExtractor.extractStills).mockResolvedValue(['file:///a.jpg']);
    const frames = framesAt30fps(200);

    await extractPhaseStills('file:///swing.mov', frames, { release: 190 });

    const [, timestamps] = vi.mocked(PoseExtractor.extractStills).mock.calls[0]!;
    // The real instant of frame 190 is 6333ms; the old maths (190 / 30.303 *
    // 1000) asked for 6270ms, two frames earlier.
    expect(timestamps[0]).toBeCloseTo(6333 + 16.5, 1);
    expect(Math.abs(timestamps[0]! - (190 / 30.303) * 1000)).toBeGreaterThan(33);
  });

  it("leaves basketball's four stills exactly as they were", async () => {
    vi.mocked(PoseExtractor.extractStills).mockResolvedValue([
      'file:///a.jpg', 'file:///b.jpg', 'file:///c.jpg', 'file:///d.jpg',
    ]);

    const stills = await extractPhaseStills('file:///shot.mov', framesAt30fps(20), BASKETBALL_PHASES);

    expect(stills).toEqual({
      setup: 'file:///a.jpg',
      dip: 'file:///b.jpg',
      release: 'file:///c.jpg',
      followThrough: 'file:///d.jpg',
    });
  });

  // Nothing degrades silently: zero resolved phases used to mean an empty
  // timestamp array, an empty result, and no error for the caller to show.
  it('throws rather than grabbing nothing when no phases were resolved', async () => {
    await expect(extractPhaseStills('file:///swing.mov', framesAt30fps(5), {})).rejects.toThrow(
      /^extractPhaseStills: no phases were resolved for this attempt - nothing to grab a still at$/,
    );
    expect(PoseExtractor.extractStills).not.toHaveBeenCalled();
  });

  // A phase name this skill never resolved reads back `undefined` from the
  // index signature; that used to become NaN and cross the bridge.
  it('names the bad frame instead of sending NaN across the bridge', async () => {
    await expect(extractPhaseStills('file:///swing.mov', framesAt30fps(5), { release: 99 })).rejects.toThrow(
      /stillSeekMs: frame 99 is outside a 5-frame series/,
    );
  });
});

import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { FrameLandmarks, Phases } from 'pipeline';
import type { SupabaseStore } from 'supabase-client';
import { renderKeyFrameStills } from '../renderKeyFrameStills';

// Rendering itself (ffmpeg frame grab + canvas draw) has its own cost and
// its own coverage - these tests are about WHICH phases get rendered, which
// is control flow, so the draw step is mocked out entirely.
vi.mock('../renderAnnotatedFrame', () => ({ renderAnnotatedFrame: vi.fn() }));
// Mocked with an explicit `default` because renderKeyFrameStills.ts does
// `import fs from 'node:fs'` - spreading only the named exports would leave
// the default import pointing at the real module and write real files.
vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  const stub = { ...actual, mkdirSync: vi.fn(), readFileSync: vi.fn(() => Buffer.from('png-bytes')) };
  return { ...stub, default: stub };
});

import { renderAnnotatedFrame } from '../renderAnnotatedFrame';

/** Every frame detected, up to the highest frame index any phase names. */
function landmarksUpTo(maxFrameIdx: number): FrameLandmarks[] {
  return Array.from({ length: maxFrameIdx + 1 }, (_, frameIdx) => ({
    frameIdx,
    timestampMs: frameIdx * 40,
    detected: true,
    image: [[0.5, 0.5, 0, 1]] as FrameLandmarks['image'],
  }));
}

function makeStore(): SupabaseStore {
  return {
    ensureBucket: vi.fn().mockResolvedValue(undefined),
    uploadObject: vi.fn().mockResolvedValue(undefined),
  } as unknown as SupabaseStore;
}

const GOLF_PHASES: Phases = { address: 0, top: 10, impact: 20, finish: 30 };
const BASKETBALL_PHASES: Phases = { setup: 0, dip: 1, release: 2, followThrough: 3 };

function inputFor(skill: string, phases: Phases) {
  return {
    store: makeStore(),
    skill: skill as never,
    extractionId: 'extraction-1',
    source: {
      kind: 'perPhase' as const,
      stillPaths: Object.fromEntries(Object.keys(phases).map((phase) => [phase, `/tmp/${phase}.jpg`])),
    },
    landmarks: landmarksUpTo(Math.max(0, ...Object.values(phases))),
    phases,
    side: 'right' as const,
    workDir: '/tmp/render-test',
  };
}

describe('renderKeyFrameStills phase coverage', () => {
  beforeEach(() => {
    vi.mocked(renderAnnotatedFrame).mockReset();
    // Resolves with the written path, same as the real one.
    vi.mocked(renderAnnotatedFrame).mockImplementation(async ({ outPath }) => outPath);
  });

  // The regression this whole change exists for: a hardcoded basketball
  // phase list rendered ZERO golf stills and warned four times instead of
  // failing, while the attempt still reached processing_status='complete'.
  it("renders one still per phase the extraction actually resolved, using that skill's own phase names", async () => {
    const input = inputFor('golf-iron-swing', GOLF_PHASES);

    await renderKeyFrameStills(input);

    expect(input.store.uploadObject).toHaveBeenCalledTimes(4);
    const uploadedPaths = vi.mocked(input.store.uploadObject).mock.calls.map((call) => call[1]);
    expect(uploadedPaths.sort()).toEqual([
      'golf-iron-swing/extraction-1/address.png',
      'golf-iron-swing/extraction-1/finish.png',
      'golf-iron-swing/extraction-1/impact.png',
      'golf-iron-swing/extraction-1/top.png',
    ]);
  });

  it("leaves basketball's four stills exactly as they were", async () => {
    const input = inputFor('basketball-free-throw', BASKETBALL_PHASES);

    await renderKeyFrameStills(input);

    const uploadedPaths = vi.mocked(input.store.uploadObject).mock.calls.map((call) => call[1]);
    expect(uploadedPaths.sort()).toEqual([
      'basketball-free-throw/extraction-1/dip.png',
      'basketball-free-throw/extraction-1/followThrough.png',
      'basketball-free-throw/extraction-1/release.png',
      'basketball-free-throw/extraction-1/setup.png',
    ]);
  });

  // The index-pairing hazard: the failure report reads back into the same
  // array the render loop mapped over. Binding the phase list once per call
  // is what keeps this name correct.
  it('names the phase that actually failed in the per-phase failure report', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.mocked(renderAnnotatedFrame).mockImplementation(async ({ outPath }) => {
      if (outPath.includes('impact')) throw new Error('ffmpeg said no');
      return outPath;
    });
    const input = inputFor('golf-iron-swing', GOLF_PHASES);

    await renderKeyFrameStills(input);

    const messages = warn.mock.calls.map((call) => String(call[0]));
    expect(messages.filter((m) => /still render failed/.test(m))).toEqual([
      expect.stringContaining('impact: still render failed'),
    ]);
    warn.mockRestore();
  });

  // Nothing degrades silently: zero resolved phases used to mean zero
  // uploads and no error at all.
  it('throws rather than uploading nothing when the extraction resolved no phases', async () => {
    const input = inputFor('golf-iron-swing', {});

    await expect(renderKeyFrameStills(input)).rejects.toThrow(
      /^renderKeyFrameStills: extraction extraction-1 \(skill golf-iron-swing\) resolved no phases - nothing to render$/,
    );
    expect(input.store.uploadObject).not.toHaveBeenCalled();
  });
});

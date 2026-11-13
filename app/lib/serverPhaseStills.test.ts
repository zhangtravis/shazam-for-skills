import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Landmark } from 'pipeline';

const mocks = vi.hoisted(() => ({ extractStills: vi.fn() }));
vi.mock('../modules/pose-extractor/src/PoseExtractorModule', () => ({ default: { extractStills: mocks.extractStills } }));

import { grabPhaseStills } from './serverPhaseStills';

const VIDEO = 'file:///Documents/attempts/clip.mov';
const body = (x: number): Landmark[] => [[x, 0.2, 0, 1]];

beforeEach(() => {
  mocks.extractStills.mockReset().mockImplementation(async (_uri: string, times: number[]) => times.map((ms) => `file:///tmp/stills/${ms}.jpg`));
});

describe('grabPhaseStills', () => {
  // The tracker measured the uploaded clip, and the phone grabs each still
  // from its own copy at the instant the server stored: the skeleton is
  // drawn on the very frame it was measured on.
  it("stills are seeked at the server's seekMs", async () => {
    const result = await grabPhaseStills(VIDEO, {
      side: 'right',
      phases: {
        preparation: { frameIdx: 12, seekMs: 400, image: body(0.1) },
        contact: { frameIdx: 41, seekMs: 1367, image: body(0.2) },
        finish: { frameIdx: 70, seekMs: 2334, image: body(0.3) },
      },
    });
    expect(mocks.extractStills).toHaveBeenCalledWith(VIDEO, [400, 1367, 2334]);
    expect(result).toEqual({
      side: 'right',
      inputs: {
        preparation: { stillPath: 'file:///tmp/stills/400.jpg', landmarks: body(0.1) },
        contact: { stillPath: 'file:///tmp/stills/1367.jpg', landmarks: body(0.2) },
        finish: { stillPath: 'file:///tmp/stills/2334.jpg', landmarks: body(0.3) },
      },
      phaseSeekMs: { preparation: 400, contact: 1367, finish: 2334 },
      skipped: [],
    });
  });

  // A key frame with no body detected has no skeleton to draw. Its still is
  // skipped (the results card shows the phase as not detected), but the
  // replay index keeps its instant: the video frame itself is still there.
  it('skips a phase with no detected body, and says so', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const result = await grabPhaseStills(VIDEO, {
      side: 'left',
      phases: {
        preparation: { frameIdx: 12, seekMs: 400, image: body(0.1) },
        contact: { frameIdx: 41, seekMs: 1367, image: null },
      },
    });
    expect(mocks.extractStills).toHaveBeenCalledWith(VIDEO, [400]);
    expect(Object.keys(result.inputs)).toEqual(['preparation']);
    expect(result.skipped).toEqual(['contact']);
    expect(result.phaseSeekMs).toEqual({ preparation: 400, contact: 1367 });
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(/contact/));
    warn.mockRestore();
  });

  it('grabs nothing when no phase has a body', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const result = await grabPhaseStills(VIDEO, { side: 'right', phases: { contact: { frameIdx: 41, seekMs: 1367, image: null } } });
    expect(mocks.extractStills).not.toHaveBeenCalled();
    expect(result.inputs).toEqual({});
    warn.mockRestore();
  });

  // Never defaulted: a guessed side would mirror every joint drawn.
  it('refuses a side it does not know', async () => {
    await expect(grabPhaseStills(VIDEO, { side: 'both', phases: {} })).rejects.toThrow(/side/);
  });
});

import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Phases } from 'pipeline';

// The native module is an Expo Native Module (`requireNativeModule`), which
// does not exist off-device - mocked with a factory so importing the module
// under test never loads it at all.
vi.mock('../modules/pose-extractor/src/PoseExtractorModule', () => ({
  default: { extractStills: vi.fn() },
}));

import PoseExtractor from '../modules/pose-extractor/src/PoseExtractorModule';
import { extractPhaseStills } from './onDeviceExtraction';

const GOLF_PHASES: Phases = { address: 0, top: 12, impact: 24, finish: 36 };
const BASKETBALL_PHASES: Phases = { setup: 0, dip: 6, release: 12, followThrough: 18 };

describe('extractPhaseStills', () => {
  beforeEach(() => {
    vi.mocked(PoseExtractor.extractStills).mockReset();
  });

  // The regression: a hardcoded basketball phase list made every golf
  // lookup `undefined`, so `(undefined / fps) * 1000` handed the native
  // module four NaN timestamps and returned four basketball-keyed entries
  // the caller could never index.
  it("grabs a still at each resolved phase's real frame time, keyed by that skill's phase names", async () => {
    vi.mocked(PoseExtractor.extractStills).mockResolvedValue([
      'file:///a.jpg', 'file:///b.jpg', 'file:///c.jpg', 'file:///d.jpg',
    ]);

    const stills = await extractPhaseStills('file:///swing.mov', GOLF_PHASES, 30);

    // frame / 30fps * 1000 -> 0, 400, 800, 1200 ms. No NaN anywhere.
    expect(PoseExtractor.extractStills).toHaveBeenCalledWith('file:///swing.mov', [0, 400, 800, 1200]);
    expect(stills).toEqual({
      address: 'file:///a.jpg',
      top: 'file:///b.jpg',
      impact: 'file:///c.jpg',
      finish: 'file:///d.jpg',
    });
  });

  it("leaves basketball's four stills exactly as they were", async () => {
    vi.mocked(PoseExtractor.extractStills).mockResolvedValue([
      'file:///a.jpg', 'file:///b.jpg', 'file:///c.jpg', 'file:///d.jpg',
    ]);

    const stills = await extractPhaseStills('file:///shot.mov', BASKETBALL_PHASES, 60);

    expect(PoseExtractor.extractStills).toHaveBeenCalledWith('file:///shot.mov', [0, 100, 200, 300]);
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
    await expect(extractPhaseStills('file:///swing.mov', {}, 30)).rejects.toThrow(
      /^extractPhaseStills: no phases were resolved for this attempt - nothing to grab a still at$/,
    );
    expect(PoseExtractor.extractStills).not.toHaveBeenCalled();
  });
});

import { describe, expect, it, vi, beforeEach } from 'vitest';
import type { FrameLandmarks, Phases } from 'pipeline';
import type { SupabaseStore } from 'supabase-client';

vi.mock('../renderKeyFrameStills', () => ({ renderKeyFrameStills: vi.fn() }));

import { renderKeyFrameStills } from '../renderKeyFrameStills';
import { cacheReferenceStills } from '../referenceStills';

const PHASES: Phases = { address: 31, top: 129, impact: 195, finish: 306 };
const LANDMARKS: FrameLandmarks[] = [{ frameIdx: 0, timestampMs: 0, detected: true }];

function input() {
  return {
    store: {} as SupabaseStore,
    skill: 'golf-iron-swing',
    extractionId: 'extraction-1',
    videoPath: '/inbox/iron-swing.mp4',
    fps: 30,
    landmarks: LANDMARKS,
    phases: PHASES,
    side: 'right' as const,
  };
}

describe('cacheReferenceStills', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  // The gap this closes: neither ingest script rendered reference stills, so
  // golf ingested cleanly and then showed "Not detected" in every COACH
  // panel, because nothing had ever written
  // rendered-frames/<skill>/<extractionId>/<phase>.png.
  it("renders one still per resolved phase, keyed by the extraction row just written", async () => {
    await cacheReferenceStills(input());

    expect(renderKeyFrameStills).toHaveBeenCalledWith(
      expect.objectContaining({
        skill: 'golf-iron-swing',
        extractionId: 'extraction-1',
        source: { kind: 'fromVideo', videoPath: '/inbox/iron-swing.mp4', fps: 30 },
        phases: PHASES,
        side: 'right',
      }),
    );
  });

  // A reference clip is the gold standard - there is nothing to flag on it.
  it('draws no flaw callout', async () => {
    await cacheReferenceStills(input());

    expect(vi.mocked(renderKeyFrameStills).mock.calls[0][0].priorityJointFor).toBeUndefined();
  });

  // The extraction row is already written and the clip is about to be
  // archived by the time this runs, and re-ingesting costs a full Simulator
  // build per clip. Losing all of that over a missing ffmpeg would be a far
  // worse outcome than a skill that needs `render-frames` run once.
  it('never fails an ingest over rendering - warns loudly and names the recovery command', async () => {
    vi.mocked(renderKeyFrameStills).mockRejectedValueOnce(new Error('ffmpeg not found'));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    await expect(cacheReferenceStills(input())).resolves.toBeUndefined();

    const warned = warn.mock.calls.flat().join(' ');
    expect(warned).toContain('ffmpeg not found');
    expect(warned).toContain('render-frames');
    warn.mockRestore();
  });
});

it('renders reviewed reference phases into their versioned paths', async () => {
  await cacheReferenceStills({ ...input(), skill: 'tennis-forehand', extractionId: '65b1c2c5-e42d-44e7-b3a0-1c310e77c809' });
  expect(renderKeyFrameStills).toHaveBeenLastCalledWith(expect.objectContaining({
    extractionId: '65b1c2c5-e42d-44e7-b3a0-1c310e77c809-review-v1',
    phases: { ready: 20, backswingTop: 50, contact: 179, finish: 219 },
  }));
});

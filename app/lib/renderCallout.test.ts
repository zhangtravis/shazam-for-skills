import { beforeEach, describe, expect, it, vi } from 'vitest';
import { OVERLAY_STYLE, type Landmark } from 'pipeline';

vi.mock('./pendingStills', () => ({ readPendingStills: vi.fn(), clearPendingStills: vi.fn() }));
vi.mock('./overlayRender', () => ({ renderPhaseOverlays: vi.fn() }));
vi.mock('./upload', () => ({ uploadFile: vi.fn() }));
vi.mock('./api', () => ({ getStillUploadUrls: vi.fn() }));

import { getStillUploadUrls, type CoachOutput } from './api';
import { renderPhaseOverlays } from './overlayRender';
import { clearPendingStills, readPendingStills } from './pendingStills';
import { uploadFile } from './upload';
import { renderCallout } from './renderCallout';

const LANDMARKS: Landmark[] = Array.from({ length: 33 }, () => [0.5, 0.5, 0, 1]);

const PENDING = {
  skill: 'basketball-free-throw',
  extractionId: 'extraction-1',
  side: 'right' as const,
  createdAt: 0,
  phases: {
    setup: { stillPath: 'file:///doc/pending-stills/a/setup.jpg', landmarks: LANDMARKS },
    release: { stillPath: 'file:///doc/pending-stills/a/release.jpg', landmarks: LANDMARKS },
  },
};

const COACH: CoachOutput = {
  source: 'claude',
  perPhaseFeedback: {
    release: { severity: 'major', headline: 'Elbow flares', observation: 'elbow flares', whyItMatters: null, correction: null, priorityJoint: 'elbow' },
    setup: { severity: 'good', headline: 'On target', observation: 'fine', whyItMatters: null, correction: null, priorityJoint: null },
    // Not one of PENDING's own phases - calloutColorFor is a plain function
    // over coachOutput.perPhaseFeedback, so exercising the 'minor' branch
    // doesn't require this phase to actually be rendered.
    dip: { severity: 'minor', headline: 'Dip shallow', observation: 'knee bend short of band', whyItMatters: null, correction: null, priorityJoint: 'knee' },
  },
  overallFeedback: 'ok',
  drillNames: [],
  progressNote: null,
};

describe('renderCallout', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(readPendingStills).mockReturnValue(PENDING);
    vi.mocked(getStillUploadUrls).mockResolvedValue({ stillUploadUrls: { setup: 'https://up/setup', release: 'https://up/release' } });
    vi.mocked(renderPhaseOverlays).mockResolvedValue({ setup: 'file:///setup.jpg', release: 'file:///release.jpg' });
    vi.mocked(uploadFile).mockResolvedValue(undefined);
  });

  it('does nothing when the attempt has nothing pending', async () => {
    vi.mocked(readPendingStills).mockReturnValue(null);
    await renderCallout('attempt-1', COACH);
    expect(getStillUploadUrls).not.toHaveBeenCalled();
    expect(renderPhaseOverlays).not.toHaveBeenCalled();
  });

  it("draws each phase's own priority joint and uploads the results", async () => {
    await renderCallout('attempt-1', COACH);

    const priorityJointFor = vi.mocked(renderPhaseOverlays).mock.calls[0][3];
    expect(priorityJointFor('release')).toBe('elbow');
    expect(priorityJointFor('setup')).toBeNull();
    expect(uploadFile).toHaveBeenCalledTimes(2);
    expect(uploadFile).toHaveBeenCalledWith('file:///release.jpg', 'https://up/release', 'image/jpeg');
  });

  // Step 5's entire point: a 'minor' phase gets the amber token, everything
  // else (including 'major' - out of band, but louder than amber earns) falls
  // through to buildOverlayPlan's own default. Asserted against the token,
  // not the literal hex, so a token-value change can't silently pass this.
  it("colours only a 'minor' phase's callout amber, leaving the rest to buildOverlayPlan's default", async () => {
    await renderCallout('attempt-1', COACH);

    const calloutColorFor = vi.mocked(renderPhaseOverlays).mock.calls[0][4];
    expect(calloutColorFor?.('dip')).toBe(OVERLAY_STYLE.flagMinor);
    expect(calloutColorFor?.('release')).toBeUndefined();
    expect(calloutColorFor?.('setup')).toBeUndefined();
  });

  it('clears the pending inputs ONLY after every upload succeeds', async () => {
    await renderCallout('attempt-1', COACH);
    expect(clearPendingStills).toHaveBeenCalledWith('attempt-1');
  });

  it('leaves the pending inputs in place when an upload fails, so the next launch retries', async () => {
    vi.mocked(uploadFile).mockRejectedValueOnce(new Error('offline'));
    await expect(renderCallout('attempt-1', COACH)).rejects.toThrow('offline');
    expect(clearPendingStills).not.toHaveBeenCalled();
  });

  it('leaves the pending inputs in place when the render fails', async () => {
    vi.mocked(renderPhaseOverlays).mockRejectedValue(new Error('no rasterizer'));
    await expect(renderCallout('attempt-1', COACH)).rejects.toThrow('no rasterizer');
    expect(clearPendingStills).not.toHaveBeenCalled();
  });

  // C1 regression guard: renderPhaseOverlays uses Promise.allSettled internally
  // and can NEVER reject (unlike the mock above, which is a real-implementation
  // impossibility that proves nothing about this path). A total render failure
  // resolves to {} - zero phases, zero dispatched uploads, an instantly-resolving
  // Promise.all([]) - and used to run straight into clearPendingStills despite
  // nothing having rendered or uploaded, permanently destroying unrecoverable
  // inputs. renderCallout must throw instead of letting that fall through.
  it('throws and leaves the pending inputs in place when every phase fails to render (resolves to {})', async () => {
    vi.mocked(renderPhaseOverlays).mockResolvedValue({});
    await expect(renderCallout('attempt-1', COACH)).rejects.toThrow(/attempt-1/);
    expect(uploadFile).not.toHaveBeenCalled();
    expect(clearPendingStills).not.toHaveBeenCalled();
  });

  it('skips a phase the server did not mint a URL for, rather than uploading nowhere, and warns rather than failing silently', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.mocked(getStillUploadUrls).mockResolvedValue({ stillUploadUrls: { release: 'https://up/release' } });
    await renderCallout('attempt-1', COACH);
    expect(uploadFile).toHaveBeenCalledTimes(1);
    expect(uploadFile).toHaveBeenCalledWith('file:///release.jpg', 'https://up/release', 'image/jpeg');
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('attempt-1/setup'));
    warnSpy.mockRestore();
  });
});

it('keeps raw inputs for retry when the clean companion cannot upload', async () => {
 vi.mocked(readPendingStills).mockReturnValue(PENDING);
 vi.mocked(getStillUploadUrls).mockResolvedValue({stillUploadUrls:{setup:'annotated'},cleanStillUploadUrls:{setup:'clean-setup',release:'clean-release'}});
 vi.mocked(uploadFile).mockRejectedValue(new Error('clean upload failed'));
 vi.mocked(clearPendingStills).mockClear();
 await expect(renderCallout('attempt-clean',COACH)).rejects.toThrow('clean upload failed');
 expect(clearPendingStills).not.toHaveBeenCalled();
});

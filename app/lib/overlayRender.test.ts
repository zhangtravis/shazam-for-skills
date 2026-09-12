import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Landmark } from 'pipeline';

vi.mock('../modules/pose-extractor/src/PoseExtractorModule', () => ({
  default: { renderOverlay: vi.fn() },
}));
const mockDirectoryInstances: { dir: unknown; exists: boolean; create: ReturnType<typeof vi.fn> }[] = [];

vi.mock('expo-file-system', () => ({
  Paths: { cache: { uri: 'file:///cache/' } },
  Directory: class {
    uri = 'file:///cache/overlay-renders/';
    exists = false;
    create = vi.fn();
    constructor(dir: unknown, _name: string) {
      const instance = { dir, exists: false, create: vi.fn() };
      mockDirectoryInstances.push(instance);
      this.exists = instance.exists;
      this.create = instance.create;
    }
  },
  File: class {
    uri: string;
    constructor(_dir: unknown, name: string) {
      this.uri = `file:///cache/overlay-renders/${name}`;
    }
  },
}));

import PoseExtractor from '../modules/pose-extractor/src/PoseExtractorModule';
import { renderPhaseOverlays } from './overlayRender';

const LANDMARKS: Landmark[] = Array.from({ length: 33 }, () => [0.5, 0.5, 0, 1]);

describe('renderPhaseOverlays', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockDirectoryInstances.length = 0;
    vi.mocked(PoseExtractor.renderOverlay).mockImplementation(async (_i, _p, out) => out);
  });

  it('hands the native rasterizer a plan built by pipeline, one call per phase', async () => {
    const { Paths } = await import('expo-file-system');

    const result = await renderPhaseOverlays(
      'attempt-1',
      { setup: { stillPath: 'file:///a.jpg', landmarks: LANDMARKS }, release: { stillPath: 'file:///b.jpg', landmarks: LANDMARKS } },
      'right',
      () => null,
    );

    expect(PoseExtractor.renderOverlay).toHaveBeenCalledTimes(2);
    const [imagePath, planJson] = vi.mocked(PoseExtractor.renderOverlay).mock.calls[0];
    expect(imagePath).toBe('file:///a.jpg');
    const plan = JSON.parse(planJson);
    expect(plan.strokes.length).toBeGreaterThan(0);
    expect(plan.circles).toEqual([]);
    expect(Object.keys(result).sort()).toEqual(['release', 'setup']);

    // Regression guard: Directory must be constructed with Paths.cache, not Paths.document,
    // so rendered overlays go to upload scratch (cache, reclaimed by OS) not local persistence (document).
    expect(mockDirectoryInstances).toHaveLength(1);
    expect(mockDirectoryInstances[0].dir).toBe(Paths.cache);
  });

  it('passes each phase its OWN priority joint, so only flagged phases get a circle', async () => {
    await renderPhaseOverlays(
      'attempt-1',
      { setup: { stillPath: 'file:///a.jpg', landmarks: LANDMARKS }, release: { stillPath: 'file:///b.jpg', landmarks: LANDMARKS } },
      'right',
      (phase) => (phase === 'release' ? 'elbow' : null),
    );

    const byImage = new Map(
      vi.mocked(PoseExtractor.renderOverlay).mock.calls.map((c) => [c[0], JSON.parse(c[1])]),
    );
    expect(byImage.get('file:///a.jpg').circles).toEqual([]);
    expect(byImage.get('file:///b.jpg').circles).toHaveLength(1);
  });

  it('one phase failing does not take the others down', async () => {
    vi.mocked(PoseExtractor.renderOverlay).mockImplementation(async (image, _p, out) => {
      if (image === 'file:///a.jpg') throw new Error('bad jpeg');
      return out;
    });

    const result = await renderPhaseOverlays(
      'attempt-1',
      { setup: { stillPath: 'file:///a.jpg', landmarks: LANDMARKS }, release: { stillPath: 'file:///b.jpg', landmarks: LANDMARKS } },
      'right',
      () => null,
    );

    // setup failed, release succeeded
    expect(result).toEqual({ release: 'file:///cache/overlay-renders/attempt-1_release.jpg' });

    // Verify renderOverlay was called once for setup (failed) and once for release (succeeded).
    // Both calls must happen even though setup rejects — Promise.allSettled runs all, not short-circuit.
    expect(PoseExtractor.renderOverlay).toHaveBeenCalledTimes(2);
    const calls = vi.mocked(PoseExtractor.renderOverlay).mock.calls;
    expect(calls[0][0]).toBe('file:///a.jpg'); // setup tried first
    expect(calls[1][0]).toBe('file:///b.jpg'); // release tried second
  });
});

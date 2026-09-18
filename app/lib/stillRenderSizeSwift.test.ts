import { execFileSync, spawnSync } from 'node:child_process';
import { globSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { OVERLAY_STYLE } from 'pipeline';

// The phone's rasterizer sizes its stills in Swift, which this suite cannot
// load. These tests cover the two ways that can break without a device: the
// size math, and the cap silently disagreeing with the node-canvas rasterizer
// that draws the reference stills beside it.
const MODULE_DIR = path.join(__dirname, '..', 'modules', 'pose-extractor');
const IOS_DIR = path.join(MODULE_DIR, 'ios');
const SIZE_SOURCE = path.join(IOS_DIR, 'StillRenderSize.swift');
const SWIFT_TESTS = path.join(MODULE_DIR, 'tests', 'still-render-size', 'main.swift');

const swiftcAvailable = spawnSync('swiftc', ['--version'], { stdio: 'ignore' }).status === 0;

describe('StillRenderSize.swift', () => {
  // Skipped rather than failed off macOS: swiftc is a toolchain, not an npm
  // dependency. On this project's Macs it is always present with Xcode.
  it.skipIf(!swiftcAvailable)('passes its standalone Swift tests', () => {
    const outDir = mkdtempSync(path.join(tmpdir(), 'still-render-size-'));
    try {
      const binary = path.join(outDir, 'tests');
      execFileSync('swiftc', ['-o', binary, SIZE_SOURCE, SWIFT_TESTS], { stdio: 'pipe' });
      const run = spawnSync(binary, { encoding: 'utf8' });
      expect(run.status, run.stdout + run.stderr).toBe(0);
      expect(run.stdout).toContain('all passed');
    } finally {
      rmSync(outDir, { recursive: true, force: true });
    }
  }, 120_000);

  // Two rasterizers, one plan whose stroke widths are absolute pixels: if the
  // caps diverge, the athlete's still and the reference beside it draw the
  // same lines at different relative thicknesses, and only a phone shows it.
  it('caps at exactly pipeline\'s OVERLAY_STYLE.maxRenderEdge', () => {
    const swift = readFileSync(SIZE_SOURCE, 'utf8');
    const declared = /static let maxEdge: CGFloat = (\d+)/.exec(swift);
    expect(declared, 'maxEdge declaration not found in StillRenderSize.swift').not.toBeNull();
    expect(Number(declared![1])).toBe(OVERLAY_STYLE.maxRenderEdge);
  });

  it('is compiled into the pod, while its standalone tests are not', () => {
    const podspec = readFileSync(path.join(IOS_DIR, 'PoseExtractor.podspec'), 'utf8');
    const line = podspec.split('\n').find((entry) => entry.trim().startsWith('s.source_files'));
    if (!line) throw new Error('s.source_files not found in the podspec');
    const compiled = [...line.matchAll(/['"]([^'"]+)['"]/g)].flatMap((match) => globSync(match[1]!, { cwd: IOS_DIR }));
    expect(compiled).toContain('StillRenderSize.swift');
    expect(compiled.some((file) => file.endsWith('main.swift'))).toBe(false);
  });

  it('is used by the renderer, not just defined', () => {
    expect(readFileSync(path.join(IOS_DIR, 'OverlayRenderer.swift'), 'utf8')).toContain('StillRenderSize.fit(');
  });
});

import { execFileSync, spawnSync } from 'node:child_process';
import { globSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

// The analyzing bar's fill comes from Swift, which this vitest suite cannot
// load. These tests keep the three ways that can break without a device from
// breaking silently: the progress math, the file compiling into the pod, and
// the event being registered on the module.
const MODULE_DIR = path.join(__dirname, '..', 'modules', 'pose-extractor');
const IOS_DIR = path.join(MODULE_DIR, 'ios');
const PROGRESS_SOURCE = path.join(IOS_DIR, 'ExtractionProgress.swift');
const SWIFT_TESTS = path.join(MODULE_DIR, 'tests', 'extraction-progress', 'main.swift');

const swiftcAvailable = spawnSync('swiftc', ['--version'], { stdio: 'ignore' }).status === 0;

describe('ExtractionProgress.swift', () => {
  // Skipped rather than failed off macOS: swiftc is a toolchain, not an npm
  // dependency. On this project's Macs it is always present with Xcode.
  it.skipIf(!swiftcAvailable)('passes its standalone Swift tests', () => {
    const outDir = mkdtempSync(path.join(tmpdir(), 'extraction-progress-'));
    try {
      const binary = path.join(outDir, 'tests');
      execFileSync('swiftc', ['-o', binary, PROGRESS_SOURCE, SWIFT_TESTS], { stdio: 'pipe' });
      const run = spawnSync(binary, { encoding: 'utf8' });
      expect(run.status, run.stdout + run.stderr).toBe(0);
      expect(run.stdout).toContain('all passed');
    } finally {
      rmSync(outDir, { recursive: true, force: true });
    }
  }, 120_000);

  it('is matched by the podspec source_files pattern, while its tests are not', () => {
    const podspec = readFileSync(path.join(IOS_DIR, 'PoseExtractor.podspec'), 'utf8');
    const line = podspec.split('\n').find((l) => l.trim().startsWith('s.source_files '));
    if (!line) throw new Error('s.source_files not found in the podspec');
    const patterns = [...line.matchAll(/['"]([^'"]+)['"]/g)].map((m) => m[1]);
    const compiled = patterns.flatMap((p) => globSync(p, { cwd: IOS_DIR }));
    expect(compiled).toContain('ExtractionProgress.swift');
    expect(compiled.some((file) => file.endsWith('main.swift'))).toBe(false);
  });

  it('is shared with mac-reference-harness, which compiles PoseExtractionHarness.swift too', () => {
    const projectYml = readFileSync(path.join(__dirname, '..', '..', 'mac-reference-harness', 'project.yml'), 'utf8');
    expect(projectYml).toContain('../app/modules/pose-extractor/ios/ExtractionProgress.swift');
  });

  it('is wired to an onExtractProgress event the module registers', () => {
    const module = readFileSync(path.join(IOS_DIR, 'PoseExtractorModule.swift'), 'utf8');
    expect(module).toContain('static let extractProgressEvent = "onExtractProgress"');
    expect(module).toContain('Events(PoseExtractorModule.extractProgressEvent)');
    expect(module).toContain('sendEvent(PoseExtractorModule.extractProgressEvent');
  });
});

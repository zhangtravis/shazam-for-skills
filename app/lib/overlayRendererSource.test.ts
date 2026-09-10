import { globSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

// Same failure mode podspecResources.test.ts guards, one file over: a Swift
// file that no s.source_files pattern matches compiles nothing, CocoaPods
// warns about nothing, and the app fails at runtime with an unimplemented
// native method. Cheap to assert here, invisible until a device otherwise.
const PODSPEC = path.join(__dirname, '..', 'modules', 'pose-extractor', 'ios', 'PoseExtractor.podspec');
const IOS_DIR = path.dirname(PODSPEC);

describe('OverlayRenderer.swift', () => {
  it('exists where the module expects it', () => {
    expect(globSync('OverlayRenderer.swift', { cwd: IOS_DIR })).toEqual(['OverlayRenderer.swift']);
  });

  it('is matched by a podspec source_files pattern, so it actually compiles', () => {
    const source = readFileSync(PODSPEC, 'utf8');
    const line = source.split('\n').find((l) => l.trim().startsWith('s.source_files '));
    if (!line) throw new Error('s.source_files not found in the podspec');
    const patterns = [...line.matchAll(/['"]([^'"]+)['"]/g)].map((m) => m[1]);
    const matched = patterns.some((p) => globSync(p, { cwd: IOS_DIR }).includes('OverlayRenderer.swift'));
    expect(matched, `no s.source_files pattern matches OverlayRenderer.swift`).toBe(true);
  });

  it('registers renderOverlay on the module', () => {
    const module = readFileSync(path.join(IOS_DIR, 'PoseExtractorModule.swift'), 'utf8');
    expect(module).toContain('AsyncFunction("renderOverlay")');
  });
});

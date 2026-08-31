import { globSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

// Guards the one podspec failure mode that no other check in this repo can
// see: CocoaPods resolves every file pattern relative to the directory
// holding the .podspec, and it does NOT warn when a pattern matches zero
// files. A wrong prefix therefore builds clean, ships, and only fails on a
// real device - which is how `s.resource = 'ios/Resources/*.task'` (resolving
// to ios/ios/Resources/) reached an iPhone as "analyzeOnDevice: no bundled
// model" while the Swift in the same pod compiled and ran fine.
const PODSPEC = path.join(__dirname, '..', 'modules', 'pose-extractor', 'ios', 'PoseExtractor.podspec');

function patternsFor(attribute: 's.source_files' | 's.resource'): string[] {
  const source = readFileSync(PODSPEC, 'utf8');
  const line = source.split('\n').find((l) => l.trim().startsWith(`${attribute} `));
  if (!line) throw new Error(`${attribute} not found in ${PODSPEC}`);
  return [...line.matchAll(/['"]([^'"]+)['"]/g)].map((m) => m[1]);
}

describe('PoseExtractor.podspec file patterns', () => {
  it('bundles the pose model - every s.resource pattern matches a real file', () => {
    const patterns = patternsFor('s.resource');
    expect(patterns.length).toBeGreaterThan(0);
    for (const pattern of patterns) {
      const matches = globSync(pattern, { cwd: path.dirname(PODSPEC) });
      expect(matches, `s.resource pattern "${pattern}" matches no file`).not.toEqual([]);
    }
  });

  it('compiles the Swift - every s.source_files pattern matches a real file', () => {
    for (const pattern of patternsFor('s.source_files')) {
      const matches = globSync(pattern, { cwd: path.dirname(PODSPEC) });
      expect(matches, `s.source_files pattern "${pattern}" matches no file`).not.toEqual([]);
    }
  });

  it('keeps the model where the Swift lookup and Resources/README.md expect it', () => {
    const model = path.join(path.dirname(PODSPEC), 'Resources', 'pose_landmarker_full.task');
    expect(globSync('Resources/pose_landmarker_full.task', { cwd: path.dirname(PODSPEC) })).toEqual([
      path.relative(path.dirname(PODSPEC), model),
    ]);
  });
});

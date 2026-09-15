/**
 * Every image the app loads from `api/` arrives as a signed URL whose token
 * changes on every response, so a bare `source={{ uri }}` misses the image
 * cache and re-downloads the still on every poll and every history load.
 * That was most of the Supabase Storage egress bill (2026-09-14).
 * `stillSource` builds the stable cache key; this keeps every image using it.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const appRoot = path.resolve(import.meta.dirname, '..');

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) return name === 'node_modules' || name === 'modules' ? [] : sourceFiles(full);
    return /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) ? [full] : [];
  });
}

const files = ['app', 'components', 'lib'].flatMap((dir) => sourceFiles(path.join(appRoot, dir)));

describe('remote images', () => {
  it('load through stillSource, never a bare uri', () => {
    const offenders: string[] = [];
    for (const file of files) {
      const text = readFileSync(file, 'utf8');
      for (const match of text.matchAll(/<(Image|ImageBackground)\b[^>]*?\bsource=\{([^}]*)\}/gs)) {
        if (!match[2]!.trim().startsWith('stillSource(')) offenders.push(`${path.relative(appRoot, file)}: source={${match[2]}}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it('are only rendered with expo-image, which honours cacheKey', () => {
    const offenders = files.filter((file) => /import\s*\{[^}]*\bImage\b[^}]*\}\s*from\s*'react-native'/.test(readFileSync(file, 'utf8')));
    expect(offenders.map((file) => path.relative(appRoot, file))).toEqual([]);
  });
});

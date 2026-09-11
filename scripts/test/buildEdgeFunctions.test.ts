import { describe, it, expect } from 'vitest';
import fs from 'node:fs/promises';
import path from 'node:path';
import { buildEdgeFunctions } from '../buildEdgeFunctions';

describe('function packaging', () => {
  it('bundles workspace code and skills without a developer filesystem dependency', async () => {
    await buildEdgeFunctions();
    for (const name of ['api', 'coach-worker']) {
      const code = await fs.readFile(path.resolve(import.meta.dirname, '../../supabase/functions', name, 'dist/index.js'), 'utf8');
      expect(code).toContain('golf-iron-swing');
      expect(code).toContain('basketball-free-throw');
      expect(code).not.toMatch(/from ["'](?:pipeline|coach|skill-registry|supabase-client)["']/);
      expect(code).not.toMatch(/from ["']node:fs["']/);
      expect(code).not.toContain('scripts/.env');
      expect(code).toMatch(/npm:@supabase\/supabase-js@\d+\.\d+\.\d+/);
    }
  });
  it('fails if deployment content is absent', async () => {
    await expect(buildEdgeFunctions('/does-not-exist')).rejects.toThrow();
  });
});

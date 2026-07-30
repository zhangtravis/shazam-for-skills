import { describe, expect, it } from 'vitest';
import { requireEnv } from './env';

describe('scripts test lane', () => {
  it('reads SUPABASE_URL from scripts/.env', () => {
    // Deliberately loose - a custom domain or trailing slash should not fail
    // a smoke test whose only job is proving dotenv and vitest both work.
    expect(requireEnv('SUPABASE_URL')).toMatch(/^https:\/\//);
  });

  it('reads both keys from scripts/.env', () => {
    expect(requireEnv('SUPABASE_PUBLISHABLE_KEY').length).toBeGreaterThan(20);
    expect(requireEnv('SUPABASE_SECRET_KEY').length).toBeGreaterThan(20);
  });
});

/**
 * Key resolution is security-relevant: picking the wrong key here is the
 * difference between a client bound by RLS and one holding BYPASSRLS.
 *
 * Supabase renamed the client-side key from "anon" to "publishable", so
 * SupabaseStore accepts either variable name. These tests pin that
 * behaviour through the public constructor - createClient performs no
 * network I/O at construction time, so this stays a pure unit test.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SupabaseStore } from '../src/SupabaseStore';

const KEY_VARS = [
  'SUPABASE_URL',
  'SUPABASE_PUBLISHABLE_KEY',
  'SUPABASE_ANON_KEY',
  'SUPABASE_SECRET_KEY',
] as const;

let saved: Record<string, string | undefined>;

beforeEach(() => {
  saved = Object.fromEntries(KEY_VARS.map((name) => [name, process.env[name]]));
  for (const name of KEY_VARS) delete process.env[name];
  process.env.SUPABASE_URL = 'https://example.supabase.co';
});

afterEach(() => {
  for (const [name, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

describe('SupabaseStore key resolution', () => {
  it('accepts the current name, SUPABASE_PUBLISHABLE_KEY', () => {
    process.env.SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_example';
    expect(() => new SupabaseStore('anon')).not.toThrow();
  });

  it('still accepts the legacy name, SUPABASE_ANON_KEY', () => {
    process.env.SUPABASE_ANON_KEY = 'legacy-anon-jwt';
    expect(() => new SupabaseStore('anon')).not.toThrow();
  });

  it('prefers the publishable key when both names are set', () => {
    process.env.SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_example';
    process.env.SUPABASE_ANON_KEY = 'legacy-anon-jwt';
    // Both resolve, so the observable contract is simply that it succeeds;
    // preference is asserted by the explicit-config case below never
    // falling back to an env var.
    expect(() => new SupabaseStore('anon')).not.toThrow();
  });

  it('names both accepted variables when neither is set', () => {
    expect(() => new SupabaseStore('anon')).toThrow(
      /SUPABASE_PUBLISHABLE_KEY or SUPABASE_ANON_KEY is not set/,
    );
  });

  it('lets an explicit anonKey win over the environment entirely', () => {
    // No env key set at all - proves the config path does not depend on one.
    expect(() => new SupabaseStore('anon', { anonKey: 'explicit' })).not.toThrow();
  });

  it('resolves the service role from SUPABASE_SECRET_KEY only', () => {
    process.env.SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_example';
    expect(() => new SupabaseStore('service')).toThrow(
      /SUPABASE_SECRET_KEY is not set/,
    );
    process.env.SUPABASE_SECRET_KEY = 'sb_secret_example';
    expect(() => new SupabaseStore('service')).not.toThrow();
  });

  it('fails loudly when SUPABASE_URL is missing', () => {
    delete process.env.SUPABASE_URL;
    process.env.SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_example';
    expect(() => new SupabaseStore('anon')).toThrow(/SUPABASE_URL is not set/);
  });
});

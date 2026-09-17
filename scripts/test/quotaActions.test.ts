import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * A quota action lives in two places that must agree: `consume_api_quota`'s
 * case expression (which decides the hourly ceiling) and
 * `api_quota_windows.action`'s check constraint (which decides whether the row
 * may be stored at all).
 *
 * On 2026-09-17 they disagreed on production. Migration 20260916120000 added
 * 'classify' to the function only, so every skill detection reached the
 * function's INSERT and was rejected by the older constraint. Because the quota
 * is consumed in `authorize`, before the route runs, the edge handler reported
 * it as a bare 503 "Service temporarily unavailable" - and the app sat at
 * "Analyzing your form… 100%".
 *
 * Reading the migrations rather than the database is deliberate: this must fail
 * on the laptop of whoever adds the next action, before anything is applied,
 * and with no network. `npm run check-state` and the live `rlsIsolation` suite
 * cannot cover it - one never reads SQL, the other only runs on demand.
 */
const MIGRATIONS = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'supabase', 'migrations');

/** Every migration's text, oldest first - the order Postgres applies them, so
 * the LAST match for a definition is the one in force. */
function migrationsInOrder(): string[] {
  return readdirSync(MIGRATIONS)
    .filter((name) => name.endsWith('.sql'))
    .sort()
    .map((name) => readFileSync(path.join(MIGRATIONS, name), 'utf8'));
}

function quotedNames(fragment: string): string[] {
  return [...fragment.matchAll(/'([a-z_]+)'/g)].map((match) => match[1]!).sort();
}

/** The action list in the newest `check (action in (...))` still standing. */
function constraintActions(): string[] {
  let actions: string[] | null = null;
  for (const sql of migrationsInOrder()) {
    for (const match of sql.matchAll(/check\s*\(\s*action\s+in\s*\(([^)]*)\)/gi)) {
      actions = quotedNames(match[1]!);
    }
  }
  if (!actions) throw new Error('no api_quota_windows action check constraint found in supabase/migrations');
  return actions;
}

/** The actions named in the newest `consume_api_quota` body. */
function functionActions(): string[] {
  let actions: string[] | null = null;
  for (const sql of migrationsInOrder()) {
    for (const match of sql.matchAll(/function public\.consume_api_quota[\s\S]*?case quota_action([\s\S]*?)end/gi)) {
      actions = quotedNames(match[1]!);
    }
  }
  if (!actions) throw new Error('no consume_api_quota function found in supabase/migrations');
  return actions;
}

describe('api quota actions', () => {
  it('the check constraint allows exactly the actions the function meters', () => {
    expect(constraintActions()).toEqual(functionActions());
  });

  it('covers every action SupabaseStore.consumeApiQuota can be called with', () => {
    // Kept as a literal rather than derived from the TypeScript union: the
    // point is to fail when someone widens the union and forgets the SQL, and
    // a test that reads the union would simply move with it.
    expect(functionActions()).toEqual(['attempt', 'classify', 'submit']);
  });
});

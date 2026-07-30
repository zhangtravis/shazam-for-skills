# RLS Policies Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give the four core tables read-only RLS policies scoped to the signed-in user, and prove the isolation guarantee with a live integration test.

**Architecture:** One migration (`0003_rls_policies.sql`) enables RLS explicitly and creates SELECT-only policies for the `authenticated` role. Ownership for the two tables that have no `user_id` column is resolved through `security definer stable` helper functions rather than denormalising the column. A new vitest lane in the `scripts/` workspace seeds two real users with the service key, signs both in, and asserts each sees only their own rows.

**Tech Stack:** Postgres RLS, Supabase Auth admin API, `@supabase/supabase-js` v2, vitest 3, tsx, TypeScript 5.

Design spec: `docs/superpowers/specs/2026-07-29-rls-policies-design.md`. Issue: [#2](https://github.com/zhangtravis/shazam-for-skills/issues/2).

## Global Constraints

- **No INSERT, UPDATE or DELETE policies.** Under RLS an absent policy denies. Writes stay service-role-only by construction.
- **Do not edit `0001_schema.sql` or `0002_storage_policies.sql`.** `CLAUDE.md` forbids editing an applied migration. `0003`'s header comment supersedes `0001`'s stale "RLS is intentionally left disabled" claim in prose.
- **`pipeline/` stays pure** — no filesystem, no network, no Node-only imports. The RLS test therefore lives in `scripts/`, never in `pipeline/`.
- **The test must authenticate with `SUPABASE_PUBLISHABLE_KEY`.** `SUPABASE_SECRET_KEY` carries `BYPASSRLS`; a test using it passes against arbitrarily broken policies.
- **The test must use a throwaway skill id**, format `rls-test-<runId>`. `upsertReferenceBand` conflicts on the `skill` unique constraint, so a real skill id would overwrite a genuine reference band.
- **Test users use the email prefix `rls-test+<runId>@example.com`** so an orphaned user from a crashed run is identifiable and removable.
- **All table access goes through `SupabaseStore`** per `CLAUDE.md`. The two exceptions, both test-only and both commented as such: the Auth admin API (not a table operation, absent from the store) and teardown row deletes (the store has no delete methods and the app never deletes these rows).
- **Every SQL policy predicate uses `(select auth.uid())`, not bare `auth.uid()`**, so Postgres hoists the call out of the per-row loop.
- **CI is disabled** (`CLAUDE.md` § CI/CD). Every verification step in this plan is run by hand.

---

### Task 1: Test harness, anon-key plumbing, and the live-state audit

Establishes that `scripts/` can run tests at all, adds the anon key the RLS test needs, and settles the `0001`-vs-issue-#2 contradiction with evidence before any policy is written.

**Files:**
- Modify: `scripts/package.json` (add `vitest` devDependency, `test` and `audit-rls` scripts)
- Modify: `scripts/tsconfig.json:22` (widen `include` so `test/` is typechecked)
- Modify: `scripts/.env.example` (add `SUPABASE_PUBLISHABLE_KEY`)
- Create: `scripts/auditRlsState.ts`
- Create: `scripts/test/env.ts` (shared env accessor)
- Create: `scripts/test/smoke.test.ts` (proves the lane runs; deleted in Task 2)

**Interfaces:**
- Consumes: nothing.
- Produces: `requireEnv(name: string): string` exported from `scripts/test/env.ts`; npm scripts `test` and `audit-rls` in the `scripts` workspace.

- [ ] **Step 1: Add vitest and the two npm scripts to `scripts/package.json`**

In the `"scripts"` block add:

```json
    "test": "vitest run",
    "audit-rls": "tsx auditRlsState.ts",
```

In `"devDependencies"` add, matching the version `pipeline/package.json` already pins:

```json
    "vitest": "^3.2.0"
```

- [ ] **Step 2: Widen the tsconfig include so tests are typechecked**

`scripts/tsconfig.json` currently ends with `"include": ["*.ts"]`, which covers root-level files only. Replace that line with:

```json
  "include": ["*.ts", "test/**/*.ts"]
```

Without this, `npx tsc --noEmit` in `scripts/` silently skips every test file.

- [ ] **Step 3: Add `SUPABASE_PUBLISHABLE_KEY` to `scripts/.env.example`**

Append below the existing `SUPABASE_SECRET_KEY` line:

```
# Publishable/anon key - safe to ship client-side. Required by the RLS
# isolation test: the secret key has BYPASSRLS and would make it pass
# against arbitrarily broken policies.
SUPABASE_PUBLISHABLE_KEY=
```

Then put the real value in `scripts/.env` (which is gitignored). **This is a human step** —
the key comes from the Supabase dashboard under Project Settings → API Keys, labelled `anon`
/ `publishable`. It is safe to ship in a client, unlike `SUPABASE_SECRET_KEY`, but it is still
a credential: do not paste it into a commit, an issue, or a chat transcript. Ask Travis to add
it and confirm, rather than reading it back to display it.

- [ ] **Step 4: Install the new dependency**

Run from the repo root (workspaces hoist; installing from a workspace directory produces a partial tree):

```bash
npm install
```

Expected: completes, `node_modules/.bin/vitest` now resolves.

- [ ] **Step 5: Create the shared env accessor**

Create `scripts/test/env.ts`:

```ts
// Fails loudly on a missing variable rather than letting a test fail later
// with a confusing auth error. See CLAUDE.md's error-handling rule.
import 'dotenv/config';

export function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(
      `${name} is not set. Copy scripts/.env.example to scripts/.env and fill it in.`,
    );
  }
  return value;
}
```

- [ ] **Step 6: Write a smoke test that proves the lane runs**

Create `scripts/test/smoke.test.ts`:

```ts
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
```

- [ ] **Step 7: Run the smoke test**

```bash
npm test --workspace scripts
```

Expected: PASS, 2 tests. If it fails on `SUPABASE_PUBLISHABLE_KEY is not set`, the human step above has
not happened yet — stop and ask, do not work around it by using the secret key.

- [ ] **Step 8: Write the audit script**

Create `scripts/auditRlsState.ts`:

```ts
/**
 * Behavioural probe for RLS state on the four core tables.
 *
 * 0001_schema.sql says "RLS is intentionally left disabled on these
 * tables"; issue #2 and STATE.md say RLS was enabled by hand on
 * 2026-07-29. No migration enables it, so the live database has drifted
 * from supabase/migrations/ and neither document can be trusted.
 *
 * PostgREST does not expose pg_catalog, so pg_class introspection is not
 * available from the client. Comparing anon row counts against service-key
 * row counts answers the operative question directly: can a client
 * actually read these tables?
 *
 * See docs/superpowers/specs/2026-07-29-rls-policies-design.md "Step 0".
 */
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { requireEnv } from './test/env';

const TABLES = [
  'video_clips',
  'pose_extractions',
  'reference_bands',
  'attempt_evaluations',
] as const;

async function countRows(
  client: SupabaseClient,
  table: string,
): Promise<string> {
  // head: true asks PostgREST for the count only, no row payload.
  const { count, error } = await client
    .from(table)
    .select('*', { count: 'exact', head: true });
  if (error) return `ERROR: ${error.message}`;
  return String(count ?? 0);
}

async function main(): Promise<void> {
  const url = requireEnv('SUPABASE_URL');
  const anon = createClient(url, requireEnv('SUPABASE_PUBLISHABLE_KEY'));
  const service = createClient(url, requireEnv('SUPABASE_SECRET_KEY'));

  console.log('table'.padEnd(22) + 'anon'.padEnd(18) + 'service');
  for (const table of TABLES) {
    const anonCount = await countRows(anon, table);
    const serviceCount = await countRows(service, table);
    console.log(table.padEnd(22) + anonCount.padEnd(18) + serviceCount);
  }

  console.log('\nHow to read this:');
  console.log('  anon 0, service > 0   -> RLS is ON with no policies. Issue #2 confirmed.');
  console.log('  anon == service > 0   -> RLS is OFF. 0001_schema.sql is right, the issue is wrong.');
  console.log('  anon ERROR            -> investigate before writing the migration.');
}

main().catch((err: unknown) => {
  console.error(err);
  process.exit(1);
});
```

- [ ] **Step 9: Run the audit and record the result**

```bash
npm run audit-rls --workspace scripts
```

Expected: a four-row table. **Write the observed output into the task's commit message** — this is the evidence that settles the contradiction.

If every table reports `anon 0 / service 0`, the tables are simply empty and the probe is inconclusive. In that case seed one throwaway row with the service key, re-run, then delete it.

- [ ] **Step 10: Typecheck and commit**

```bash
cd scripts && npx tsc --noEmit && cd ..
npm test --workspace scripts
git add scripts/package.json scripts/tsconfig.json scripts/.env.example \
        scripts/auditRlsState.ts scripts/test/env.ts scripts/test/smoke.test.ts \
        package-lock.json
git commit -m "test: add scripts test lane and an RLS state audit probe

Refs #2"
```

Expected: typecheck clean, 1 test passing.

---

### Task 2: The failing RLS isolation test

Writes the whole test before any policy exists, so it fails for the right reason and then goes green in Task 3.

**Files:**
- Create: `scripts/test/rlsIsolation.test.ts`
- Delete: `scripts/test/smoke.test.ts` (superseded — its job was proving the lane runs)

**Interfaces:**
- Consumes: `requireEnv` from `scripts/test/env.ts` (Task 1).
- Produces: nothing consumed by later tasks.

- [ ] **Step 1: Write the test**

Create `scripts/test/rlsIsolation.test.ts`:

```ts
/**
 * Live RLS isolation test for the four core tables.
 *
 * This cannot be a unit test: the thing under test IS Postgres's row
 * filter, so it needs real Postgres and a real JWT. It therefore lives in
 * scripts/ rather than pipeline/, which CLAUDE.md requires stay free of
 * network and Node-only imports.
 *
 * It authenticates with SUPABASE_PUBLISHABLE_KEY on purpose. SUPABASE_SECRET_KEY
 * has BYPASSRLS, so a test written on it would pass against arbitrarily
 * broken policies.
 *
 * Fixtures use a throwaway skill id because upsertReferenceBand conflicts
 * on the `skill` unique constraint - a real skill id would overwrite a
 * genuine reference band.
 *
 * See docs/superpowers/specs/2026-07-29-rls-policies-design.md.
 */
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { SupabaseStore, videoClipPath } from 'supabase-client';
import type {
  ContractMetrics,
  DiffResult,
  CoachOutput,
  FrameLandmarks,
  MetricDiff,
  Phase,
  Phases,
  ToleranceBand,
  ToleranceProfile,
} from 'pipeline';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { requireEnv } from './env';

const runId = Date.now().toString(36);
const SKILL = `rls-test-${runId}`;
const PASSWORD = `pw-${runId}-Aa1!`;

// ---------------------------------------------------------------- fixtures

const phases: Phases = { setup: 0, dip: 1, release: 2, followThrough: 3 };

const metrics: ContractMetrics = {
  elbowAngle: { phase: 'setup', value: 90 },
  stanceWidthRatio: { phase: 'setup', value: 1.1 },
  kneeBend: { phase: 'dip', value: 120 },
  elbowFlare: { phase: 'release', value: 10 },
  releaseElbowExtension: { phase: 'release', value: 170 },
  followThroughHold: { phase: 'followThrough', value: 0.4 },
};

const toleranceBand = (phase: Phase, mean: number): ToleranceBand => ({
  phase,
  mean,
  range: [mean - 5, mean + 5],
  nClips: 2,
});

const profile: ToleranceProfile = {
  elbowAngle: toleranceBand('setup', 90),
  stanceWidthRatio: toleranceBand('setup', 1.1),
  kneeBend: toleranceBand('dip', 120),
  elbowFlare: toleranceBand('release', 10),
  releaseElbowExtension: toleranceBand('release', 170),
  followThroughHold: toleranceBand('followThrough', 0.4),
};

const metricDiff = (phase: Phase, value: number): MetricDiff => ({
  phase,
  userValue: value,
  referenceMean: value,
  referenceRange: [value - 5, value + 5],
  deltaFromMean: 0,
  inBand: true,
});

const diffs: DiffResult = {
  elbowAngle: metricDiff('setup', 90),
  stanceWidthRatio: metricDiff('setup', 1.1),
  kneeBend: metricDiff('dip', 120),
  elbowFlare: metricDiff('release', 10),
  releaseElbowExtension: metricDiff('release', 170),
  followThroughHold: metricDiff('followThrough', 0.4),
};

const coachOutput: CoachOutput = {
  source: 'fallback',
  perPhaseFeedback: { release: { feedback: 'stub', priorityJoint: null } },
  overallFeedback: 'stub',
  drillNames: [],
  progressNote: null,
};

// One undetected frame is enough - nothing here asserts on landmark content.
const landmarks: FrameLandmarks[] = [
  { frameIdx: 0, timestampMs: 0, detected: false },
];

// ---------------------------------------------------------------- state

interface Seeded {
  userId: string;
  email: string;
  clipId: string;
  extractionId: string;
  evaluationId: string;
  client: SupabaseClient;
}

let url: string;
let anonKey: string;
let admin: SupabaseClient;
let store: SupabaseStore;
let referenceClipId: string;
let referenceBandId: string;
let a: Seeded;
let b: Seeded;

async function seedUser(label: 'a' | 'b'): Promise<Seeded> {
  const email = `rls-test+${runId}-${label}@example.com`;

  // Auth admin API, not a table operation - SupabaseStore has no auth
  // surface, so this uses a raw admin client deliberately.
  const { data: created, error: createError } = await admin.auth.admin.createUser({
    email,
    password: PASSWORD,
    email_confirm: true,
  });
  if (createError) throw new Error(`createUser(${label}): ${createError.message}`);
  const userId = created.user.id;

  // Seeded with the service key so user_id is populated even though issue
  // #4 (auth) has not landed and nothing populates it in production yet.
  const clip = await store.createVideoClip({
    skill: SKILL,
    role: 'attempt',
    storagePath: videoClipPath(SKILL, 'attempt', `${label}.mp4`),
    userId,
  });
  const extraction = await store.createPoseExtraction({
    clipId: clip.id,
    fps: 30,
    canonicalYawDegrees: 0,
    shootingSide: 'right',
    keyFrames: phases,
    features: metrics,
    landmarks,
  });
  const evaluation = await store.createAttemptEvaluation({
    poseExtractionId: extraction.id,
    referenceBandId,
    diffs,
    coachOutput,
    feedbackText: 'stub',
  });

  const client = createClient(url, anonKey);
  const { error: signInError } = await client.auth.signInWithPassword({
    email,
    password: PASSWORD,
  });
  if (signInError) {
    throw new Error(
      `signInWithPassword(${label}): ${signInError.message}. ` +
        'If this says the provider is disabled, enable email auth in the ' +
        'Supabase dashboard (see the spec\'s "Steps that need a human").',
    );
  }

  return {
    userId,
    email,
    clipId: clip.id,
    extractionId: extraction.id,
    evaluationId: evaluation.id,
    client,
  };
}

beforeAll(async () => {
  url = requireEnv('SUPABASE_URL');
  anonKey = requireEnv('SUPABASE_PUBLISHABLE_KEY');
  admin = createClient(url, requireEnv('SUPABASE_SECRET_KEY'));
  store = new SupabaseStore('service');

  // Shared reference data must exist before any evaluation:
  // attempt_evaluations.reference_band_id is `not null references
  // reference_bands(id)`.
  const referenceClip = await store.createVideoClip({
    skill: SKILL,
    role: 'reference',
    label: `rls-test-reference-${runId}`,
    storagePath: videoClipPath(SKILL, 'reference', 'reference.mp4'),
  });
  referenceClipId = referenceClip.id;
  const band = await store.upsertReferenceBand({
    skill: SKILL,
    metrics: profile,
    sourceExtractionIds: [],
  });
  referenceBandId = band.id;

  a = await seedUser('a');
  b = await seedUser('b');
}, 60_000);

afterAll(async () => {
  // Teardown uses a raw service client: SupabaseStore has no delete
  // methods because the application never deletes these rows.
  // video_clips -> pose_extractions -> attempt_evaluations are ON DELETE
  // CASCADE, so removing the clips clears the whole chain. reference_bands
  // is referenced WITHOUT cascade, so it must go after.
  await admin.from('video_clips').delete().eq('skill', SKILL);
  await admin.from('reference_bands').delete().eq('skill', SKILL);
  for (const user of [a, b]) {
    if (user?.userId) await admin.auth.admin.deleteUser(user.userId);
  }
}, 60_000);

// ---------------------------------------------------------------- assertions

describe('RLS isolation on the four core tables', () => {
  it('1: user A reads their own clip and not user B\'s', async () => {
    const { data, error } = await a.client
      .from('video_clips')
      .select('id')
      .eq('role', 'attempt')
      .eq('skill', SKILL);
    expect(error).toBeNull();
    const ids = (data ?? []).map((row) => row.id);
    expect(ids).toContain(a.clipId);
    expect(ids).not.toContain(b.clipId);
  });

  it('2: user B reads their own clip and not user A\'s', async () => {
    const { data, error } = await b.client
      .from('video_clips')
      .select('id')
      .eq('role', 'attempt')
      .eq('skill', SKILL);
    expect(error).toBeNull();
    const ids = (data ?? []).map((row) => row.id);
    expect(ids).toContain(b.clipId);
    expect(ids).not.toContain(a.clipId);
  });

  it('3: both users read the shared reference clip and band', async () => {
    for (const user of [a, b]) {
      const { data: clips } = await user.client
        .from('video_clips')
        .select('id')
        .eq('id', referenceClipId);
      expect((clips ?? []).map((row) => row.id)).toContain(referenceClipId);

      const { data: bands } = await user.client
        .from('reference_bands')
        .select('id')
        .eq('id', referenceBandId);
      expect((bands ?? []).map((row) => row.id)).toContain(referenceBandId);
    }
  });

  it('4: user A cannot read user B\'s extraction or evaluation', async () => {
    const { data: extractions } = await a.client
      .from('pose_extractions')
      .select('id')
      .eq('id', b.extractionId);
    expect(extractions ?? []).toHaveLength(0);

    const { data: evaluations } = await a.client
      .from('attempt_evaluations')
      .select('id')
      .eq('id', b.evaluationId);
    expect(evaluations ?? []).toHaveLength(0);

    // Control: A's own rows ARE visible, so a blanket denial does not pass.
    const { data: ownExtraction } = await a.client
      .from('pose_extractions')
      .select('id')
      .eq('id', a.extractionId);
    expect(ownExtraction ?? []).toHaveLength(1);
  });

  it('5: user A cannot write - INSERT errors, UPDATE and DELETE affect nothing', async () => {
    // No INSERT policy exists, so Postgres raises 42501.
    const { error: insertError } = await a.client.from('video_clips').insert({
      skill: SKILL,
      role: 'attempt',
      storage_path: videoClipPath(SKILL, 'attempt', 'forged.mp4'),
      user_id: a.userId,
    });
    expect(insertError).not.toBeNull();

    // No UPDATE or DELETE policy exists, so these match zero rows and
    // return success - there is nothing to catch. Assert on rows affected.
    const { data: updated } = await a.client
      .from('video_clips')
      .update({ storage_path: 'tampered' })
      .eq('id', a.clipId)
      .select();
    expect(updated ?? []).toHaveLength(0);

    const { data: deleted } = await a.client
      .from('video_clips')
      .delete()
      .eq('id', a.clipId)
      .select();
    expect(deleted ?? []).toHaveLength(0);

    // Confirm with the service key that the row really is untouched.
    const { data: actual } = await admin
      .from('video_clips')
      .select('storage_path')
      .eq('id', a.clipId)
      .single();
    expect(actual?.storage_path).toBe(
      videoClipPath(SKILL, 'attempt', 'a.mp4'),
    );
  });

  it('6: an anon client with no JWT reads zero rows from all four tables', async () => {
    const anon = createClient(url, anonKey);
    for (const table of [
      'video_clips',
      'pose_extractions',
      'reference_bands',
      'attempt_evaluations',
    ]) {
      const { count, error } = await anon
        .from(table)
        .select('*', { count: 'exact', head: true });
      expect(error, `${table} should not error`).toBeNull();
      expect(count ?? 0, `${table} should be empty for anon`).toBe(0);
    }
  });
});
```

- [ ] **Step 2: Delete the smoke test**

```bash
rm scripts/test/smoke.test.ts
```

Its only purpose was proving the lane runs, which the real test now does.

- [ ] **Step 3: Typecheck**

```bash
cd scripts && npx tsc --noEmit && cd ..
```

Expected: clean. If `SupabaseStore` or `videoClipPath` fail to resolve, confirm `supabase-client` exports both from its index.

- [ ] **Step 4: Run the test and confirm it fails for the right reason**

```bash
npm test --workspace scripts
```

Expected: **FAIL**, and which assertions fail tells you the live RLS state, matching Task 1's audit:

| Audit said | Expect to fail | Because |
|---|---|---|
| RLS on, no policies | 1, 2, 3, 4 | Everything is denied, so nothing is readable — including A's own rows |
| RLS off | 5, 6 | Nothing is denied, so anon reads everything and A can write |

If instead **every** assertion passes, stop — that means policies already exist and the premise needs re-checking. If `beforeAll` throws on `signInWithPassword`, email auth is disabled in the project; that is a human step from the spec.

- [ ] **Step 5: Commit the failing test**

```bash
git add scripts/test/rlsIsolation.test.ts
git rm scripts/test/smoke.test.ts
git commit -m "test: add failing RLS isolation test for the four core tables

Fails before 0003 lands. Which assertions fail identifies the live RLS
state - see the table in the plan.

Refs #2"
```

---

### Task 3: The migration

Writes the policies, has Travis apply them, and turns the Task 2 test green.

**Files:**
- Create: `supabase/migrations/0003_rls_policies.sql`

**Interfaces:**
- Consumes: the failing test from Task 2.
- Produces: SQL functions `public.can_read_clip(uuid)` and `public.can_read_extraction(uuid)`, both `security definer stable`, executable by `authenticated`.

- [ ] **Step 1: Write the migration**

Create `supabase/migrations/0003_rls_policies.sql`:

```sql
-- Read-only RLS policies for the four core tables. Issue #2.
--
-- SUPERSEDES 0001_schema.sql's header claim that "RLS is intentionally left
-- disabled on these tables". That is no longer true: RLS was enabled by hand
-- in the Supabase Studio dashboard on 2026-07-29, with no policies, which
-- denies everything by default. 0001 is deliberately NOT edited - CLAUDE.md
-- forbids editing an applied migration.
--
-- Design: docs/superpowers/specs/2026-07-29-rls-policies-design.md
--
-- Shape of the read surface this creates, for role `authenticated`:
--
--   video_clips          reference clips, plus own attempts
--   pose_extractions     those belonging to a readable clip
--   reference_bands      all rows (shared gold-standard data)
--   attempt_evaluations  those chaining back to an own clip
--
-- No INSERT/UPDATE/DELETE policies are created anywhere in this file. Under
-- RLS an absent policy denies, so client writes are impossible by
-- construction rather than by a convention someone has to remember. Every
-- write flows through the API and workers on the service-role key, which has
-- BYPASSRLS. See docs/design/README.md's system diagram, steps 11 and 17.

-- Declared explicitly even though the dashboard already enabled these. A
-- migration that assumes a dashboard click is not reproducible on a fresh
-- project.
alter table video_clips         enable row level security;
alter table pose_extractions    enable row level security;
alter table reference_bands     enable row level security;
alter table attempt_evaluations enable row level security;

-- ---------------------------------------------------------------- helpers
--
-- Only video_clips carries user_id. pose_extractions reaches a user via
-- clip_id, and attempt_evaluations needs two hops. These helpers hold that
-- traversal in one place instead of duplicating it across three policies,
-- and keep user_id un-denormalised (docs/design/README.md's planned-changes
-- table adds user_id to video_clips only).
--
-- Three properties, each load-bearing:
--
--   security definer  the inner read skips RLS, so a child table's policy is
--                     not coupled to video_clips' own policy. Without this,
--                     editing video_clips' policy later would silently shift
--                     pose_extractions visibility.
--   stable            evaluated once per statement instead of once per row.
--   set search_path   a definer function without a pinned search_path is a
--                     privilege-escalation hole: a caller can shadow the
--                     objects it references.
--
-- (select auth.uid()) rather than bare auth.uid() lets Postgres hoist the
-- call out of the per-row loop.

create or replace function public.can_read_clip(clip uuid)
returns boolean
language sql
security definer
stable
set search_path = public
as $$
  select exists (
    select 1
    from video_clips c
    where c.id = clip
      and (c.role = 'reference' or c.user_id = (select auth.uid()))
  );
$$;

revoke all on function public.can_read_clip(uuid) from public;
grant execute on function public.can_read_clip(uuid) to authenticated;

create or replace function public.can_read_extraction(extraction uuid)
returns boolean
language sql
security definer
stable
set search_path = public
as $$
  select exists (
    select 1
    from pose_extractions e
    where e.id = extraction
      and public.can_read_clip(e.clip_id)
  );
$$;

revoke all on function public.can_read_extraction(uuid) from public;
grant execute on function public.can_read_extraction(uuid) to authenticated;

-- ---------------------------------------------------------------- policies
--
-- `drop policy if exists` + `create policy` keeps this file re-runnable;
-- Postgres has no `create policy if not exists`. Same pattern as
-- 0002_storage_policies.sql.

-- Reference clips are ownerless by design (user_id is null, role is
-- 'reference'), so role is the discriminator rather than a user_id backfill.
drop policy if exists "read reference or own clips" on video_clips;
create policy "read reference or own clips"
  on video_clips
  for select
  to authenticated
  using (role = 'reference' or user_id = (select auth.uid()));

drop policy if exists "read extractions for readable clips" on pose_extractions;
create policy "read extractions for readable clips"
  on pose_extractions
  for select
  to authenticated
  using (public.can_read_clip(clip_id));

-- Aggregate gold-standard data, one row per skill, no owner. Every signed-in
-- user needs it to render a comparison at all.
drop policy if exists "read all reference bands" on reference_bands;
create policy "read all reference bands"
  on reference_bands
  for select
  to authenticated
  using (true);

drop policy if exists "read own evaluations" on attempt_evaluations;
create policy "read own evaluations"
  on attempt_evaluations
  for select
  to authenticated
  using (public.can_read_extraction(pose_extraction_id));
```

- [ ] **Step 2: Apply the migration — human step**

CI is disabled, so this is hand-applied. Ask Travis to paste the whole file into the Supabase Studio SQL editor and run it, then confirm.

Do not proceed until he confirms. The file alone changes nothing.

- [ ] **Step 3: Run the test and confirm it now passes**

```bash
npm test --workspace scripts
```

Expected: PASS, 6 tests.

If assertion 4 fails while 1 and 2 pass, the helper functions are wrong — check that both were created and that `grant execute ... to authenticated` ran.

If assertion 3 fails, `reference_bands`' `using (true)` policy did not apply, or the reference `video_clips` row's `role` is not exactly `'reference'`.

- [ ] **Step 4: Re-run the audit to confirm the new state**

```bash
npm run audit-rls --workspace scripts
```

Expected: `anon 0` for all four tables, service counts unchanged. Anon has no policy, so it reads nothing — which is assertion 6 restated at the CLI.

- [ ] **Step 5: Commit**

```bash
git add supabase/migrations/0003_rls_policies.sql
git commit -m "feat: add read-only RLS policies for the four core tables

SELECT-only for `authenticated`. Ownership resolved through two security
definer stable helpers rather than denormalising user_id onto the child
tables. No write policies: under RLS an absent policy denies, so client
writes are impossible by construction.

Applied by hand in the Studio SQL editor - CI is disabled during the MVP
push (CLAUDE.md § CI/CD).

Verified: npm test --workspace scripts -> 6 passing.

Closes #2"
```

---

### Task 4: Documentation and closeout

**Files:**
- Modify: `STATE.md`
- Modify: `docs/superpowers/specs/2026-07-29-rls-policies-design.md:5` (Status line)

- [ ] **Step 1: Update `STATE.md`'s "Works today"**

Add, with the command that proves it, per `CLAUDE.md`'s rule that nothing enters this section without one:

```
- RLS policies on all four tables, read-only for `authenticated` — `npm test --workspace scripts` → 6 passing (two real users, isolation proven both directions)
```

- [ ] **Step 2: Remove the resolved blockers from `STATE.md`**

Delete the "RLS is enabled on all four tables with no table policies" entry under "Blocked / needs a human" — it is fixed. Replace the schema-drift entry with what the audit actually found, since it is now evidence rather than suspicion.

- [ ] **Step 3: Check `STATE.md` still fits its cap**

```bash
grep -c '[^[:space:]]' STATE.md
npm run check-state --workspace scripts
```

Expected: under 60 non-blank lines, `checkState: ok`. Note `wc -l` is the wrong measure — `checkState.ts` counts non-blank lines only.

- [ ] **Step 4: Flip the spec's status line**

Change line 5 of the spec from `**Status:** Approved, not yet implemented` to:

```markdown
**Status:** Implemented 2026-07-29 — migration 0003, test `scripts/test/rlsIsolation.test.ts`
```

- [ ] **Step 5: Record the storage-path finding on issue #3**

`paths.ts` builds `video-clips/<skill>/<role>/<filename>` with **no user segment**, so #3 cannot be fixed by writing a smarter storage policy — there is nothing in the path identifying the owner. Post that as a comment so it is not rediscovered later:

```bash
gh issue comment 3 --body "Found while implementing #2: \`paths.ts\` builds \`video-clips/<skill>/<role>/<filename>\` with no user segment, so a storage policy has nothing to scope on. \`storage.objects.owner\` will not work either, since uploads arrive via signed URL or the service key. Two workable options: put the user in the path (\`<skill>/attempt/<user_id>/<file>\`, matched with \`(storage.foldername(name))[3] = auth.uid()::text\`), or drop client SELECT on the buckets entirely and serve everything through short-lived signed URLs minted after an RLS-backed check. The second keeps one authorization source instead of two conventions that must agree."
```

- [ ] **Step 6: Full verification and commit**

```bash
npm run check-state --workspace scripts
npm test --workspace pipeline
npm test --workspace scripts
for w in pipeline supabase-client scripts; do (cd "$w" && npx tsc --noEmit); done
git add STATE.md docs/superpowers/specs/2026-07-29-rls-policies-design.md
git commit -m "docs: record RLS policies as working, close out #2

Refs #2"
```

Expected: `checkState: ok`, 101 pipeline tests passing, 6 scripts tests passing, typecheck clean in all three workspaces.

- [ ] **Step 7: Confirm the issue closed**

```bash
gh issue view 2 --json state,stateReason -q '.state + " / " + (.stateReason // "n/a")'
```

Expected: `CLOSED / COMPLETED`, from Task 3's `Closes #2`. If it is still open, the commit message trailer did not take — close it by hand with a comment pointing at the migration.

**Not done by this plan, deliberately:** `SESSION-NOTES.md`. ADR 0007 specifies that file is "written by the humans, for the humans," and Richard is the audience — `pickShootingSide` is his code and #9/#10 just unblocked. Travis writes that entry.

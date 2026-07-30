# RLS policies for the four core tables

**Date:** 2026-07-29
**Issue:** [#2](https://github.com/zhangtravis/shazam-for-skills/issues/2) — Write RLS policies for all four tables
**Status:** Implemented 2026-07-29 — migration 0003, test `scripts/test/rlsIsolation.test.ts`
**Author:** Travis (design session with Claude)

Read `docs/ARCHITECTURE.md` § Data model for what the four tables mean. This spec only
covers who may read them.

---

## Problem

RLS is enabled on `video_clips`, `pose_extractions`, `reference_bands`, and
`attempt_evaluations`, and **no table policies exist**. Postgres denies everything by default
once RLS is on, so the first client to use the anon key gets zero rows from every query and it
will read as a data bug rather than a permissions one. This blocks Phase 3 entirely.

### The repo currently contradicts itself

`0001_schema.sql`'s header says:

> RLS is intentionally left disabled on these tables

Issue #2 and `STATE.md` both say RLS *was* enabled on all four tables on 2026-07-29. No
migration enables it, so it was almost certainly enabled by hand in the Supabase Studio
dashboard. Two consequences:

1. The live database has drifted from `supabase/migrations/`, which is the exact failure class
   that left 3 of 8 migrations unapplied in v1.
2. `STATE.md` records that the RLS claim came from Richard and was never independently
   verified.

**This spec does not edit `0001_schema.sql`.** `CLAUDE.md` forbids editing an applied
migration. `0003`'s header comment supersedes the stale claim in prose, the same way ADRs are
superseded rather than rewritten.

### Why this is safe to land today

The only current caller is `scripts/`, using the service-role key, which carries `BYPASSRLS`.
No client application exists. So strict policies cannot lock anyone out of anything that works
today — the usual danger of shipping RLS is not live yet.

---

## Decisions

| Decision | Choice | Why |
|---|---|---|
| Scope of #2 | Full policies **and** a live isolation test | `auth.admin.createUser` mints real users with the service key, so the acceptance criteria can be met without waiting on #4's sign-in UI |
| Reference data reads | Any authenticated user | Matches ADR 0004's real-accounts-from-day-1 stance; the diagram makes sign-in step 1 |
| Owner lookup for child tables | `security definer stable` helper functions | Keeps `user_id` in one place, no backfill, no drift, and decouples child policies from `video_clips`' own policy |
| Client write access | None. SELECT only | The v2 diagram routes every insert through the API and workers on the service key. A stolen anon key or JWT cannot write |
| Test target | Shared project, ephemeral prefixed users, cleaned up | No Supabase CLI installed and no local Postgres; this works today with zero new toolchain |

### Rejected, and why

- **Denormalising `user_id` onto all three child tables.** Flat, fast policies, but duplicated
  ownership data that can drift, a trigger to maintain, and it deviates from
  `docs/design/README.md`'s recorded migration plan, which adds `user_id` to `video_clips` only.
- **Inline `EXISTS` subqueries with no helper.** Self-contained SQL, but duplicates the logic
  three times, needs a two-hop join inline for `attempt_evaluations`, and implicitly inherits
  `video_clips`' RLS inside the subquery.
- **Anon-readable reference data.** Would allow a pre-sign-in skill catalog, but publishes the
  curated clips and tolerance bands to anyone holding the shippable anon key.
- **Installing the Supabase CLI for local tests.** Hermetic and repeatable, but a new toolchain
  to maintain, and it would validate the migration files rather than what is actually live in
  the project — which is the specific thing currently in doubt.
- **Doing #4 (auth) first.** Defensible, since `user_id` is unpopulated. Rejected because the
  policy shape can be proven now with service-key-seeded `user_id` values, and #2 is what
  blocks Phase 3.

---

## Step 0: audit the live state

Before writing the migration, establish what is actually true. PostgREST does not expose
`pg_catalog`, so `pg_class` introspection is unavailable from the client. Use a **behavioural
probe** instead, which answers the more useful question anyway:

Read all four tables with the anon key, then with the service key, and compare row counts.

| Anon result | Service result | Conclusion |
|---|---|---|
| 0 rows | rows present | RLS is on with no policies — issue #2's premise confirmed |
| rows present | same rows | RLS is **off**; `0001`'s comment is right and the issue is wrong |
| error | rows present | Investigate before proceeding; do not assume |

Record the outcome in `STATE.md`. This resolves the contradiction with evidence rather than
trusting either document.

---

## The migration: `supabase/migrations/0003_rls_policies.sql`

### Enable RLS explicitly

```sql
alter table video_clips         enable row level security;
alter table pose_extractions    enable row level security;
alter table reference_bands     enable row level security;
alter table attempt_evaluations enable row level security;
```

Declared even if the audit shows RLS is already on. A migration that assumes a dashboard click
is not reproducible on a fresh project.

### Ownership helpers

```sql
create or replace function public.can_read_clip(clip uuid)
returns boolean language sql security definer stable
set search_path = public as $$
  select exists (
    select 1 from video_clips c
    where c.id = clip
      and (c.role = 'reference' or c.user_id = (select auth.uid()))
  );
$$;
revoke all on function public.can_read_clip(uuid) from public;
grant execute on function public.can_read_clip(uuid) to authenticated;

create or replace function public.can_read_extraction(extraction uuid)
returns boolean language sql security definer stable
set search_path = public as $$
  select exists (
    select 1 from pose_extractions e
    where e.id = extraction and public.can_read_clip(e.clip_id)
  );
$$;
revoke all on function public.can_read_extraction(uuid) from public;
grant execute on function public.can_read_extraction(uuid) to authenticated;
```

Three properties, each load-bearing:

- **`security definer`** — the inner read skips RLS, so a child table's policy is not coupled
  to `video_clips`' policy. Without it, changing `video_clips`' policy later silently shifts
  `pose_extractions` visibility.
- **`stable`** — Postgres evaluates once per statement instead of once per row.
- **`set search_path = public`** — a definer function without a pinned search_path is a
  privilege-escalation hole, because a caller can shadow the objects it references.

### Policies

```sql
drop policy if exists "read reference or own clips" on video_clips;
create policy "read reference or own clips"
  on video_clips for select to authenticated
  using (role = 'reference' or user_id = (select auth.uid()));

drop policy if exists "read extractions for readable clips" on pose_extractions;
create policy "read extractions for readable clips"
  on pose_extractions for select to authenticated
  using (public.can_read_clip(clip_id));

drop policy if exists "read all reference bands" on reference_bands;
create policy "read all reference bands"
  on reference_bands for select to authenticated
  using (true);

drop policy if exists "read own evaluations" on attempt_evaluations;
create policy "read own evaluations"
  on attempt_evaluations for select to authenticated
  using (public.can_read_extraction(pose_extraction_id));
```

Summary of the resulting read surface:

| Table | `authenticated` may SELECT |
|---|---|
| `video_clips` | reference clips, plus own attempts |
| `pose_extractions` | those belonging to a readable clip |
| `reference_bands` | all rows |
| `attempt_evaluations` | those chaining back to an own clip |

**No INSERT, UPDATE or DELETE policies are created.** Under RLS an absent policy denies, so
writes are service-role-only by construction rather than by a convention someone must
remember.

`(select auth.uid())` rather than bare `auth.uid()` lets Postgres hoist the call out of the
per-row loop. `drop policy if exists` before each `create policy` keeps the file re-runnable,
matching the pattern `0002_storage_policies.sql` already established (Postgres has no
`create policy if not exists`).

---

## Data flow after this lands

- **`scripts/` (service key)** — unaffected, `BYPASSRLS`.
- **API and workers (service key)** — all writes, per the v2 diagram's steps 11 and 17.
- **Phone (anon key + user JWT)** — reads own attempts and shared reference data. Supabase
  Realtime honours the same SELECT policy, so the step-18 push and its authorization are one
  rule, not two.
- **Anon with no JWT** — reads nothing from these four tables.

### Known interaction with issue #3

`0002_storage_policies.sql` still grants `anon, authenticated` read on the **entire**
`video-clips` bucket. After this migration a row can be hidden while its underlying video
remains downloadable by any signed-in user. That is issue #3 and is deliberately out of scope
here, but #3 stops being cosmetic once this lands: table policies and storage policies must
agree, and until they do the storage layer is the weaker of the two.

---

## Failure modes

- **Every attempt row is invisible to its owner until #4 populates `user_id`.** `NULL = uuid`
  evaluates to NULL, not true, so the predicate never matches. Correct and inert today. The
  test works around it by having the service key set `user_id` explicitly when seeding.
- **The test needs email/password auth enabled** in the Supabase project to mint JWTs. ADR
  0004 specifies Apple and Google for real humans; email is test-only. If that provider is
  disabled, the fallback is signing a JWT with the project's JWT secret, which requires one
  more `.env` value.
- **A crashed test run can orphan auth users.** Mitigated by a `rls-test+<runid>@` email prefix
  and an idempotent cleanup pass that deletes anything matching the prefix.
- **A `security definer` function is part of the security surface.** Both helpers pin
  `search_path` and revoke `execute` from `public`, granting it only to `authenticated`.

---

## Testing

New integration lane in the `scripts/` workspace, using vitest to match `pipeline/`, run with
`npm test --workspace scripts`.

It cannot live in `pipeline/` — `CLAUDE.md` requires that workspace stay free of network and
Node-only imports. An RLS test is inherently an integration test: the thing under test is
Postgres's row filter, so it needs real Postgres and a real JWT.

**It must use `SUPABASE_PUBLISHABLE_KEY`.** `SupabaseStore` resolves `role: 'service'` to
`SUPABASE_SECRET_KEY`, which has `BYPASSRLS` — a test written on the service key passes against
arbitrarily broken policies. `SUPABASE_PUBLISHABLE_KEY` is currently in neither `.env` nor
`.env.example`; both need it.

### Fixture

Seeded with the service key, torn down afterwards. **Creation order matters** —
`attempt_evaluations.reference_band_id` is `not null references reference_bands(id)`, so the
shared band must exist before any per-user evaluation:

1. Users A and B, via `auth.admin.createUser` with `email_confirm: true`
2. One shared `video_clips` row (`role='reference'`, `user_id` NULL) and one `reference_bands`
   row
3. For each user, in order: one `video_clips` row (`role='attempt'`, `user_id` set to that
   user), one `pose_extractions` row against it, one `attempt_evaluations` row referencing that
   extraction and the shared band

`pose_extractions.key_frames`, `.features` and `.landmarks` are `not null`, as are
`attempt_evaluations.diffs`, `.coach_output` and `.feedback_text`. Minimal valid stub values
are fine; nothing here asserts on their contents.

### Assertions

| # | Assertion | Catches |
|---|---|---|
| 1 | A reads A's clip; A cannot read B's clip | The core isolation guarantee |
| 2 | B reads B's clip; B cannot read A's clip | Asymmetric policy bugs |
| 3 | A and B both read the reference clip and the band | Over-restriction that breaks the core feature |
| 4 | A cannot read B's `pose_extractions` or `attempt_evaluations` | A broken helper function, at both hop depths |
| 5 | A's INSERT **raises an error**; A's UPDATE and DELETE **affect zero rows** | An accidentally permissive write policy |
| 6 | A JWT-less anon client reads zero rows from all four tables | Regression anchor for the actual bug in #2 |

Assertion 6 is the anchor for the reported defect. Assertion 4 is the one that fails if the
`security definer` helpers are wrong.

**Assertion 5 is asymmetric on purpose, and getting it wrong would make the test lie.** With no
write policy present, Postgres does not treat the three verbs alike:

- **INSERT** raises `new row violates row-level security policy` (SQLSTATE 42501).
- **UPDATE and DELETE** match zero rows and return success. There is no error to catch, because
  the rows were filtered out before the write was ever attempted.

So a test asserting "throws" for all three would fail against correct policies. UPDATE and
DELETE must assert on the affected-row count instead, and should read the row back with the
service key afterwards to confirm it is genuinely unchanged.

---

## Out of scope

- **Issue #3**, the unscoped `video-clips` storage read policy. Separate issue, noted above.
- **Issue #4**, auth and populating `user_id`. This spec proves the policy shape without it.
- **Cohort and `source` columns** from `docs/design/README.md`'s planned-changes table. Not
  needed for RLS.
- **`make verify` and CI-applied migrations** (#6 and #5). CI is disabled during the MVP push;
  see `CLAUDE.md` § CI/CD.

## Steps that need a human

1. **Apply `0003` in the Supabase Studio SQL editor.** CI is disabled, so migrations remain
   hand-applied. Until this happens the policies exist only as a file.
2. **Confirm email/password auth is enabled** in the project, or supply the JWT secret.
3. **Add `SUPABASE_PUBLISHABLE_KEY`** to `scripts/.env`.

# Storage Access Scoping Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Close issue #3 — a signed-in user can currently read and write every object in the `video-clips` and `rendered-frames` buckets, including other people's attempt footage.

**Architecture:** Storage policies resolve an object path back to its owning database row and delegate to `0003_rls_policies.sql`'s existing `public.can_read_clip(uuid)`, so the reference-vs-owner rule is authored once. Client writes are removed entirely rather than scoped — under RLS an absent policy denies, which is the same stance `0003` took for the four tables.

**Tech Stack:** Postgres RLS on `storage.objects`, Supabase Storage, Vitest against the live Supabase project, `@supabase/supabase-js`.

**Spec:** `docs/superpowers/specs/2026-07-30-storage-access-scoping-design.md`

## Global Constraints

- **`pipeline/` stays pure.** All work here is in `supabase/migrations/`, `scripts/`, and docs. Never add filesystem or network code to `pipeline/`.
- **Never edit an applied migration.** `0002_storage_policies.sql` and `0001_schema.sql` are read-only. `0004` supersedes them by header comment.
- **All storage paths go through `supabase-client/src/paths.ts`.** Never an inline template string, in tests included.
- **All Supabase table access goes through `SupabaseStore`.** The one exception already established in `rlsIsolation.test.ts` is teardown and auth-admin calls, which use a raw client because `SupabaseStore` has no delete or auth surface.
- **Tests run against the live shared project.** Every fixture is prefixed `rls-test-`, and the cleanup filters are anchored to that prefix. Never broaden a filter — the other developer's real data is in this project.
- **Do not run `npm test --workspace scripts` while the other developer is running it.** Its sweep deletes anything matching `rls-test-`.
- **Travis runs `git commit` and `git push` himself.** Commit steps below describe what to stage and the message to use; leave the actual commit to him.

---

## Task 1: Storage isolation tests that fail against the current policies

The test comes first and must be run *before* the migration exists. Its failures are the proof that the vulnerability in issue #3 is real, not hypothetical. A test written after the fix would pass without ever demonstrating the hole.

**Files:**
- Modify: `scripts/test/rlsIsolation.test.ts` (fixtures, cleanup, and a new `describe` block)

**Interfaces:**
- Consumes: `videoClipPath`, `renderedFramePath`, `VIDEO_CLIPS_BUCKET`, `RENDERED_FRAMES_BUCKET` from `supabase-client` (all re-exported by `supabase-client/src/index.ts` via `export * from './paths'`); `SupabaseStore.ensureBucket`, `SupabaseStore.uploadObject`.
- Produces: nothing consumed by later tasks. Task 2 re-runs this file.

- [ ] **Step 1: Update the file header comment**

It currently reads "Live RLS isolation test for the four core tables", which stops being true in this task. Replace that first line with:

```ts
/**
 * Live RLS isolation test for the four core tables and the two storage
 * buckets.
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
 * See docs/superpowers/specs/2026-07-29-rls-policies-design.md and
 * docs/superpowers/specs/2026-07-30-storage-access-scoping-design.md.
 */
```

- [ ] **Step 2: Widen the `supabase-client` import**

Replace the existing import line:

```ts
import { SupabaseStore, videoClipPath } from 'supabase-client';
```

with:

```ts
import {
  RENDERED_FRAMES_BUCKET,
  SupabaseStore,
  VIDEO_CLIPS_BUCKET,
  renderedFramePath,
  videoClipPath,
} from 'supabase-client';
```

- [ ] **Step 3: Add storage fields to the `Seeded` interface and module state**

Extend the interface:

```ts
interface Seeded {
  userId: string;
  email: string;
  clipId: string;
  extractionId: string;
  evaluationId: string;
  /** Path of this user's uploaded attempt object, within VIDEO_CLIPS_BUCKET. */
  attemptPath: string;
  client: SupabaseClient;
}
```

Add alongside the existing `referenceClipId` / `referenceBandId` declarations:

```ts
let referenceObjectPath: string;
let frameObjectPath: string;
```

And alongside `createdUserIds`, using the same rationale — recorded at the moment of creation so cleanup can find it even if seeding throws later:

```ts
// Every object this run uploads, recorded the instant the upload succeeds.
// Same rationale as createdUserIds: if seeding throws partway through, the
// object is already recorded here and afterAll can still remove it instead
// of stranding it in the shared project's buckets.
const createdObjects: Array<{ bucket: string; path: string }> = [];

async function uploadFixture(
  bucket: string,
  path: string,
  contents: string,
  contentType: string,
): Promise<void> {
  await store.uploadObject(bucket, path, Buffer.from(contents), contentType);
  createdObjects.push({ bucket, path });
}
```

- [ ] **Step 4: Upload each user's attempt object in `seedUser`**

`seedUser` currently builds the attempt path inline inside the `createVideoClip` call. Hoist it so the same value is used for the row and the object — a reader and a writer drifting on a path is exactly what `paths.ts` exists to prevent. Replace the `createVideoClip` call with:

```ts
  const attemptPath = videoClipPath(SKILL, 'attempt', `${label}.mp4`);

  // Seeded with the service key so user_id is populated even though issue
  // #4 (auth) has not landed and nothing populates it in production yet.
  const clip = await store.createVideoClip({
    skill: SKILL,
    role: 'attempt',
    storagePath: attemptPath,
    userId,
  });

  // Distinguishable contents so test 12 can prove B's bytes survived an
  // overwrite attempt. An error code alone would not prove that.
  await uploadFixture(VIDEO_CLIPS_BUCKET, attemptPath, `attempt-${label}`, 'video/mp4');
```

Add `attemptPath` to the returned object:

```ts
  return {
    userId,
    email,
    clipId: clip.id,
    extractionId: extraction.id,
    evaluationId: evaluation.id,
    attemptPath,
    client,
  };
```

- [ ] **Step 5: Upload the shared reference and rendered-frame objects in `beforeAll`**

In `beforeAll`, immediately after `store = new SupabaseStore('service');`, add:

```ts
  // Idempotent - these buckets already exist in the shared project, but a
  // fresh project would otherwise fail with "Bucket not found".
  await store.ensureBucket(VIDEO_CLIPS_BUCKET);
  await store.ensureBucket(RENDERED_FRAMES_BUCKET);
```

Hoist the reference path the same way the attempt path was hoisted, replacing the `createVideoClip` reference block:

```ts
  referenceObjectPath = videoClipPath(SKILL, 'reference', 'reference.mp4');
  const referenceClip = await store.createVideoClip({
    skill: SKILL,
    role: 'reference',
    label: `rls-test-reference-${runId}`,
    storagePath: referenceObjectPath,
  });
  referenceClipId = referenceClip.id;
  await uploadFixture(VIDEO_CLIPS_BUCKET, referenceObjectPath, 'reference', 'video/mp4');
```

Then, after `a = await seedUser('a'); b = await seedUser('b');`, add the rendered-frame object. It must come after seeding because its path embeds A's extraction id:

```ts
  // rendered-frames paths embed a pose_extractions id, so this can only be
  // built once user A's extraction exists. It is A's, which is what makes
  // test 10 meaningful: B must not be able to reach it.
  frameObjectPath = renderedFramePath(SKILL, a.extractionId, 'release');
  await uploadFixture(RENDERED_FRAMES_BUCKET, frameObjectPath, 'frame-a', 'image/png');
```

- [ ] **Step 6: Add storage cleanup to `afterAll`**

Add this helper immediately above `sweepStaleTestData`:

```ts
// Recursively collects every object path under `prefix`. storage.list()
// returns one level at a time, and a folder placeholder is distinguished
// from a real object by having a null `id` - same walk as
// SupabaseStore.deleteBucketEntirely, but scoped to a prefix instead of a
// whole bucket, because these buckets hold real data.
async function listObjectsUnder(bucket: string, prefix: string): Promise<string[]> {
  const found: string[] = [];
  const walk = async (current: string): Promise<void> => {
    const { data, error } = await admin.storage.from(bucket).list(current, { limit: 1000 });
    if (error) throw new Error(`list ${bucket}/${current || '/'}: ${error.message}`);
    for (const entry of data ?? []) {
      const fullPath = current ? `${current}/${entry.name}` : entry.name;
      if (entry.id === null) await walk(fullPath);
      else found.push(fullPath);
    }
  };
  await walk(prefix);
  return found;
}

// Storage counterpart to the table sweep below. Both buckets are keyed by
// skill at the top level, so a `rls-test-` folder prefix is the same safety
// anchor the `like('skill', 'rls-test-%')` filters use. Do not broaden it.
async function sweepStaleStorage(): Promise<void> {
  for (const bucket of [VIDEO_CLIPS_BUCKET, RENDERED_FRAMES_BUCKET]) {
    try {
      const { data: folders, error } = await admin.storage.from(bucket).list('', { limit: 1000 });
      if (error) {
        console.error(`afterAll: failed to list ${bucket} for sweep`, error);
        continue;
      }
      const stale = (folders ?? []).filter((entry) => entry.name.startsWith('rls-test-'));
      for (const folder of stale) {
        const paths = await listObjectsUnder(bucket, folder.name);
        if (paths.length === 0) continue;
        const { error: removeError } = await admin.storage.from(bucket).remove(paths);
        if (removeError) {
          console.error(`afterAll: failed to sweep ${bucket}/${folder.name}`, removeError);
        }
      }
    } catch (err) {
      console.error(`afterAll: failed to sweep stale objects in ${bucket}`, err);
    }
  }
}
```

Then in `afterAll`, before the existing `admin.from('video_clips').delete()` call, add this run's own object cleanup:

```ts
  // Objects first: removing the video_clips rows below does not touch
  // storage, and a deleted row makes the object unreachable by path lookup
  // for anything but the service key.
  for (const bucket of [VIDEO_CLIPS_BUCKET, RENDERED_FRAMES_BUCKET]) {
    const paths = createdObjects.filter((o) => o.bucket === bucket).map((o) => o.path);
    if (paths.length === 0) continue;
    try {
      await admin.storage.from(bucket).remove(paths);
    } catch (err) {
      console.error(`afterAll: failed to remove objects from ${bucket}`, err);
    }
  }
```

And extend the final line of `afterAll` so the prefix sweep covers storage too:

```ts
  await sweepStaleTestData();
  await sweepStaleStorage();
```

- [ ] **Step 7: Add the `storage object isolation` describe block**

Append after the existing `describe` block, at the end of the file:

```ts
describe('storage object isolation', () => {
  it('7: user A can sign and download their own attempt object', async () => {
    const { data: signed, error: signError } = await a.client.storage
      .from(VIDEO_CLIPS_BUCKET)
      .createSignedUrl(a.attemptPath, 60);
    expect(signError).toBeNull();
    expect(signed?.signedUrl).toBeTruthy();

    const { data: blob, error: downloadError } = await a.client.storage
      .from(VIDEO_CLIPS_BUCKET)
      .download(a.attemptPath);
    expect(downloadError).toBeNull();
    expect(await blob!.text()).toBe('attempt-a');
  });

  it('8: user B cannot sign or download user A\'s attempt object', async () => {
    // Both endpoints, because they are different Storage routes: the
    // acceptance criterion names signing, while SupabaseStore.downloadObject
    // uses download.
    const { data: signed, error: signError } = await b.client.storage
      .from(VIDEO_CLIPS_BUCKET)
      .createSignedUrl(a.attemptPath, 60);
    expect(signError, 'B must not be able to sign A\'s attempt clip').not.toBeNull();
    expect(signed).toBeNull();

    const { error: downloadError } = await b.client.storage
      .from(VIDEO_CLIPS_BUCKET)
      .download(a.attemptPath);
    expect(downloadError, 'B must not be able to download A\'s attempt clip').not.toBeNull();
  });

  it('9: both users can sign the shared reference object', async () => {
    for (const user of [a, b]) {
      const { data, error } = await user.client.storage
        .from(VIDEO_CLIPS_BUCKET)
        .createSignedUrl(referenceObjectPath, 60);
      expect(error, 'reference clips stay readable by any signed-in user').toBeNull();
      expect(data?.signedUrl).toBeTruthy();
    }
  });

  it('10: a rendered frame follows its extraction\'s visibility', async () => {
    const { data: own, error: ownError } = await a.client.storage
      .from(RENDERED_FRAMES_BUCKET)
      .createSignedUrl(frameObjectPath, 60);
    expect(ownError, 'A owns the extraction this frame belongs to').toBeNull();
    expect(own?.signedUrl).toBeTruthy();

    const { error: otherError } = await b.client.storage
      .from(RENDERED_FRAMES_BUCKET)
      .createSignedUrl(frameObjectPath, 60);
    expect(otherError, 'B must not reach a frame from A\'s extraction').not.toBeNull();
  });

  it('11: user A cannot upload a new object into video-clips', async () => {
    const { error } = await a.client.storage
      .from(VIDEO_CLIPS_BUCKET)
      .upload(videoClipPath(SKILL, 'attempt', 'forged.mp4'), Buffer.from('forged'), {
        contentType: 'video/mp4',
      });
    expect(error, 'no client INSERT policy exists on storage.objects').not.toBeNull();
  });

  it('12: user A cannot overwrite user B\'s attempt object', async () => {
    await a.client.storage
      .from(VIDEO_CLIPS_BUCKET)
      .upload(b.attemptPath, Buffer.from('tampered'), {
        contentType: 'video/mp4',
        upsert: true,
      });

    // Assert on the bytes, not on the returned error. A write that is
    // rejected and a write that is silently dropped both leave B's file
    // intact, and it is the file being intact that issue #3 cares about.
    const { data, error } = await admin.storage
      .from(VIDEO_CLIPS_BUCKET)
      .download(b.attemptPath);
    expect(error).toBeNull();
    expect(await data!.text()).toBe('attempt-b');
  });
});
```

- [ ] **Step 8: Run the tests and confirm the vulnerability**

Run: `npm test --workspace scripts`

Expected: the six original tests still pass. Tests **8 and 11 FAIL**, and 10 fails on its second half. That is the point of this task — those failures *are* issue #3, reproduced:

- 8 fails because `"anon can read video clips"` grants `using (bucket_id = 'video-clips')`, so B signs A's attempt video successfully
- 10 fails because `"anon can read rendered frames"` does the same for the second bucket
- 11 fails because `"anon can upload attempt clips"` allows any authenticated write under `attempt/`

Test 12 may pass already: `0002` defines no UPDATE policy, and an upsert over an existing object is an UPDATE. Passing here is fine and expected — the spec records this as an open question, and the assertion still guards the behavior going forward.

**Do not proceed until you have seen these specific failures.** If 8 passes now, the policy state in the live database does not match `0002`, which is a bigger finding than this issue — stop and report it.

- [ ] **Step 9: Verify types still compile**

Run: `npx tsc --noEmit` from inside `scripts/`
Expected: clean, no output.

- [ ] **Step 10: Stage for Travis to commit**

Files: `scripts/test/rlsIsolation.test.ts`

Suggested message:

```
test: prove unscoped storage read/write access across users

Six live assertions against both buckets. 8, 10, and 11 fail against
0002's policies, which is the reproduction of #3.

Refs #3
```

---

## Task 2: Migration 0004 — scope reads, remove client writes

**Files:**
- Create: `supabase/migrations/0004_storage_access_scoping.sql`

**Interfaces:**
- Consumes: `public.can_read_clip(uuid)` from `0003_rls_policies.sql`, which returns true when a clip is a reference clip or is owned by the calling user.
- Produces: `public.can_read_clip_path(text)` and `public.can_read_frame_path(text)`, both `-> boolean`, both `grant execute` to `authenticated` only.

- [ ] **Step 1: Write the migration**

Create `supabase/migrations/0004_storage_access_scoping.sql`:

```sql
-- Scopes storage access to the owning user. Issue #3.
--
-- SUPERSEDES all three policies created by 0002_storage_policies.sql. That
-- file granted `to anon, authenticated` a blanket SELECT on both buckets and
-- an INSERT anywhere under the attempt/ prefix, so 0003's row-level scoping
-- hid the video_clips row while leaving the video itself downloadable by any
-- signed-in user. 0002 is deliberately NOT edited - CLAUDE.md forbids editing
-- an applied migration.
--
-- Design: docs/superpowers/specs/2026-07-30-storage-access-scoping-design.md
--
-- A storage.objects policy can only match on bucket_id, name, and owner.
-- `owner` is unusable here: uploads arrive by signed URL or the service key,
-- so it never carries the end user's identity. And paths.ts builds
-- <skill>/<role>/<filename> with no user segment. What both buckets DO carry
-- is a database key:
--
--   video-clips/<skill>/<role>/<filename>
--     the whole path is video_clips.storage_path
--
--   rendered-frames/<skill>/<pose_extraction_id>/<phase>.png
--     segment 2 is a pose_extractions primary key
--
-- So each policy resolves the object back to its owning row and delegates to
-- 0003's can_read_clip. The reference-vs-owner rule is authored once; a
-- future change to who may read a clip moves storage visibility with it.

-- ---------------------------------------------------------------- helpers
--
-- Same four properties as 0003's helpers, for the same reasons documented
-- there: security definer (so a storage policy is not coupled to video_clips'
-- own table policy), stable (evaluated once per statement), a pinned
-- search_path (a definer function without one is a privilege-escalation
-- hole), and execute granted only to authenticated.

create or replace function public.can_read_clip_path(object_path text)
returns boolean
language sql
security definer
stable
set search_path = public
as $$
  select exists (
    select 1
    from video_clips c
    where c.storage_path = object_path
      and public.can_read_clip(c.id)
  );
$$;

revoke all on function public.can_read_clip_path(text) from public;
grant execute on function public.can_read_clip_path(text) to authenticated;

-- The `case` is load-bearing, not style. A bare cast of segment 2 raises
-- 22P02 on any object whose name is not <skill>/<uuid>/<phase>.png, and that
-- error would propagate out of the policy and fail the caller's entire query
-- rather than simply denying one object. A regex guard in the `where` clause
-- would not be enough - Postgres does not guarantee where-clause evaluation
-- order, while `case` is guaranteed to evaluate only the matching branch.
create or replace function public.can_read_frame_path(object_path text)
returns boolean
language sql
security definer
stable
set search_path = public
as $$
  select case
    when (storage.foldername(object_path))[2] ~
         '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
    then exists (
      select 1
      from pose_extractions e
      where e.id = ((storage.foldername(object_path))[2])::uuid
        and public.can_read_clip(e.clip_id)
    )
    else false
  end;
$$;

revoke all on function public.can_read_frame_path(text) from public;
grant execute on function public.can_read_frame_path(text) to authenticated;

-- can_read_clip_path looks up by storage_path once per candidate object row,
-- and 0001_schema.sql indexes only (skill, label) and (skill, role).
--
-- Non-unique deliberately: nothing enforces one video_clips row per
-- storage_path today, so a unique index could fail against live data.
create index if not exists video_clips_storage_path_idx on video_clips(storage_path);

-- ---------------------------------------------------------------- read policies
--
-- `drop policy if exists` + `create policy` keeps this file re-runnable;
-- Postgres has no `create policy if not exists`. Same pattern as 0002 and
-- 0003. The drop targets 0002's exact policy names.
--
-- `to authenticated` rather than 0002's `to anon, authenticated`: anon has no
-- auth.uid() and so would read nothing regardless, and 0003 already scoped
-- every table policy the same way. Signed URLs are authorized by their
-- signature rather than by RLS, so the v2 download flow is unaffected.

drop policy if exists "anon can read video clips" on storage.objects;
create policy "read reference or own video clips"
  on storage.objects
  for select
  to authenticated
  using (bucket_id = 'video-clips' and public.can_read_clip_path(name));

drop policy if exists "anon can read rendered frames" on storage.objects;
create policy "read frames for readable extractions"
  on storage.objects
  for select
  to authenticated
  using (bucket_id = 'rendered-frames' and public.can_read_frame_path(name));

-- ---------------------------------------------------------------- writes
--
-- A drop with no replacement, which will look like an omission unless the
-- reason is written down: under RLS an absent policy denies, so client writes
-- become impossible by construction rather than by a convention someone has
-- to remember. This is 0003's exact stance on the four tables, now extended
-- from rows to objects - after this migration, every write in the system, to
-- a row or to an object, goes through the service key.
--
-- Uploads still work. The API mints a signed upload URL on the service key
-- (docs/design/README.md step 2) and the phone PUTs straight to Storage
-- (step 3); a signed URL is authorized by its signature, not by RLS.
-- scripts/'s existing uploadObject calls are unaffected for the same reason
-- 0003 did not disturb them: the service-role key carries BYPASSRLS.
--
-- No update or delete policy is created here either, for the same reason.

drop policy if exists "anon can upload attempt clips" on storage.objects;
```

- [ ] **Step 2: Apply the migration by hand — this needs a human**

There is no migration CLI configured (issue #5, deferred alongside CI). Open the Supabase Studio SQL editor for the v2 project, paste the entire contents of `0004_storage_access_scoping.sql`, and run it.

Expected: `Success. No rows returned.`

If it errors on `public.can_read_clip does not exist`, `0003` was never applied to this project — stop, because every table policy is then also missing and `STATE.md` is wrong.

- [ ] **Step 3: Re-run the tests**

Run: `npm test --workspace scripts`
Expected: **12 passing.** Tests 8, 10, and 11 now pass because the policies deny; tests 7 and 9 confirm the fix did not simply deny everyone.

If 7 or 9 fail, the helpers are denying too much — the most likely cause is a mismatch between `video_clips.storage_path` and `storage.objects.name`. Both are bucket-relative (`videoClipPath` does not prefix the bucket), so compare an actual row's `storage_path` against the object's `name` in Studio before changing the policy.

- [ ] **Step 4: Verify nothing else regressed**

Run each, expecting the stated result:

```bash
npm test --workspace pipeline          # 101 passing, 13 files
npm test --workspace supabase-client   # 7 passing
npm run check-state --workspace scripts # ok
```

- [ ] **Step 5: Stage for Travis to commit**

Files: `supabase/migrations/0004_storage_access_scoping.sql`

Suggested message:

```
feat: scope storage access to the owning user

Read policies resolve an object back to its owning row and delegate to
0003's can_read_clip. Client write policies removed entirely - an absent
policy denies, matching 0003's stance on the four tables.

Closes #3
```

Note the `Closes #3`. Per ADR 0008 the issue link lives in the commit body now, not a PR description.

---

## Task 3: Update the four documents that now describe a policy set that no longer exists

**Files:**
- Modify: `supabase-client/src/paths.ts:1-21` (header comment)
- Modify: `docs/ARCHITECTURE.md:143-148` (storage table)
- Modify: `STATE.md`
- Modify: `SESSION-NOTES.md`
- Modify: `docs/superpowers/specs/2026-07-30-storage-access-scoping-design.md` (status line)

**Interfaces:**
- Consumes: nothing. Documentation only.
- Produces: nothing.

- [ ] **Step 1: Fix the `paths.ts` header**

Its current text says the anon INSERT policy allows writes under `attempt/`. That is false after `0004`. Replace lines 4–21 (the block comment above `VIDEO_CLIPS_BUCKET`) with:

```ts
/**
 * Storage bucket layout (both buckets private - signed URL or the service
 * key required to read):
 *
 *   video-clips/<skill>/<role>/<filename>
 *     role is 'reference' or 'attempt'. Reads are scoped to the owning user:
 *     the SELECT policy resolves this path back to its video_clips row
 *     (storage_path = name) and applies the same reference-or-own rule the
 *     table itself uses. Reference clips stay readable by any signed-in
 *     user. See supabase/migrations/0004_storage_access_scoping.sql.
 *
 *   rendered-frames/<skill>/<pose_extraction_id>/<phase>.png
 *     cached skeleton-overlay stills, regenerable from a pose_extractions
 *     row at any time. Segment 2 is what its SELECT policy scopes on, so a
 *     frame is visible exactly when its extraction is.
 *
 * There are no client write policies on either bucket. Every upload goes
 * through the service-role key, or through a signed upload URL that key
 * minted - a signed URL is authorized by its signature, not by RLS.
 *
 * Every writer and reader of these buckets must build paths through the
 * functions below, never inline template strings, so the two can never
 * drift apart. The read policies now depend on that: an object whose path
 * does not match its video_clips.storage_path is unreadable by anyone but
 * the service key.
 */
```

- [ ] **Step 2: Fix the `docs/ARCHITECTURE.md` storage table**

Line 148 currently reads:

```
| `video-clips` | `<skill>/<role>/<filename>` - e.g. `basketball-free-throw/reference/free-throw-back.mp4`. Only the `attempt/` prefix is anon-writable (uploads); reference clips are uploaded by server-side tooling with the service-role key. |
```

Replace that cell's second sentence:

```
| `video-clips` | `<skill>/<role>/<filename>` - e.g. `basketball-free-throw/reference/free-throw-back.mp4`. Neither bucket is client-writable: every upload uses the service-role key or a signed upload URL minted with it. Reads are scoped to the owning user, with reference clips readable by any signed-in user - see `supabase/migrations/0004_storage_access_scoping.sql`. |
```

Check lines 143–147 in the same section for any other claim about anon writability and correct it the same way.

- [ ] **Step 3: Rewrite `STATE.md`**

It is rewritten in place, never appended to, and capped at 60 lines. Three changes:

1. In **Works today**, add:

```
- Storage objects are scoped to their owner in both buckets, and no client can write to
  either - `npm test --workspace scripts` → 12 passing, including 6 live storage assertions
  (B cannot sign or download A's attempt clip; A cannot upload or overwrite)
```

2. In **Blocked / needs a human**, delete the entire `0002_storage_policies.sql` bullet. It is fixed.

3. In the same section, update the last bullet so it no longer claims `0002` is unverified in whole — its three policies are now directly measured. Keep the part about `0001` being unverified.

- [ ] **Step 4: Prepend a `SESSION-NOTES.md` entry**

Prepend directly below the `<!-- PREPEND NEW ENTRIES DIRECTLY BELOW THIS LINE -->` marker. The section that matters is "What this means for you" — fill it in honestly, and note that it now includes an action item, because storage reads through the publishable key change behavior.

```markdown
## 2026-07-30 — Travis (second session)

**TL;DR:** Storage is no longer the weak link. Attempt videos and their rendered frames are
scoped to the owning user, and no client can write to either bucket at all. Issue #3 is closed.
One thing below changes behaviour you may be relying on.

**What changed**

- `supabase/migrations/0004_storage_access_scoping.sql` is written and applied. It replaces all
  three policies from `0002`. Reads resolve an object path back to its owning row and reuse
  `0003`'s `can_read_clip`, so the reference-vs-owner rule is written in one place instead of
  two. Scope grew past the issue as filed: `rendered-frames` had the identical hole, and the
  `attempt/` INSERT policy let anyone write anywhere under that prefix.
- Client writes to storage are gone entirely — dropped, not scoped. Under RLS an absent policy
  denies, which is the same call `0003` made for the four tables. Every write in the system,
  row or object, now goes through the service key.
- `scripts/test/rlsIsolation.test.ts` grew six storage assertions and now covers both buckets.
  It uploads real objects and asserts on returned bytes, not just error codes.

**What this means for you**

1. **Anything reading storage on the publishable key now needs a signed-in user, and only sees
   its own attempts.** Same shape as the row-level change last session: zero results is correct
   behaviour, not a bug.
2. **You cannot upload to `video-clips` from a client key at all any more.** Use the service key
   (`scripts/` already does) or a signed upload URL minted with it. Nothing in `scripts/` needed
   changing, because the service key carries BYPASSRLS.
3. **`npm test --workspace scripts` is now 12 tests and uploads real objects.** The
   "don't run it at the same time as me" warning from last session still stands, and now applies
   to bucket contents too — the sweep deletes anything under a `rls-test-` folder in either
   bucket.
4. **`0002_storage_policies.sql`'s header is now false**, the same way `0001`'s became false last
   session. Read `0004`'s header instead. Applied migrations don't get edited.

**Verified this session**

- `npm test --workspace scripts` → 12 passing, against the live database
- `npm test --workspace pipeline` → 101 passing, 13 files
- `npm test --workspace supabase-client` → 7 passing
- `npx tsc --noEmit` clean in all three workspaces
- `npm run check-state --workspace scripts` → ok
- The storage tests were run **before** the migration and failed on 8, 10, and 11 — the hole was
  reproduced before it was closed

**Still open**

- Whether `0001` matches the live schema is still unverified. `0002`'s three policies are now
  directly measured; the rest of it is not.
- Migrations are still pasted into Studio by hand (#5, deferred alongside CI).
```

- [ ] **Step 5: Flip the spec's status line**

In `docs/superpowers/specs/2026-07-30-storage-access-scoping-design.md`, change:

```
**Status:** Designed 2026-07-30 — not yet implemented
```

to:

```
**Status:** Implemented 2026-07-30 — migration 0004, tests 7–12 in `scripts/test/rlsIsolation.test.ts`
```

- [ ] **Step 6: Run the state checker**

Run: `npm run check-state --workspace scripts`
Expected: `ok`. This is what catches conflict markers and `STATE.md` exceeding 60 lines. With CI disabled nothing else will run it.

- [ ] **Step 7: Stage for Travis to commit**

Files: `supabase-client/src/paths.ts`, `docs/ARCHITECTURE.md`, `STATE.md`, `SESSION-NOTES.md`, `docs/superpowers/specs/2026-07-30-storage-access-scoping-design.md`

Suggested message:

```
docs: record storage access scoping in STATE, notes, and architecture

paths.ts and ARCHITECTURE.md both still described 0002's anon-writable
attempt/ prefix, which no longer exists.
```

---

## Definition of done

- [ ] `npm test --workspace scripts` → 12 passing
- [ ] `npm test --workspace pipeline` → 101 passing, 13 files
- [ ] `npm test --workspace supabase-client` → 7 passing
- [ ] `npx tsc --noEmit` clean in all three workspaces
- [ ] `npm run check-state --workspace scripts` → ok
- [ ] `STATE.md` "Works today" carries the command that proves the storage claim
- [ ] Issue #3's three acceptance boxes map to tests 8 (owner scoping), 9 (reference still readable), and the migration itself
- [ ] `Closes #3` appears in the migration commit body

## Deliberately not in this plan

- **Re-enabling CI.** Deferred by `CLAUDE.md` § CI/CD. Do not invest here.
- **Verifying `0001` against the live schema.** Real, and still open, but a different task.
- **A `vitest.config.ts` to serialize test files.** Not needed while all live assertions share one file. It becomes necessary the moment a second live test file is added — see the spec's § Testing for why.

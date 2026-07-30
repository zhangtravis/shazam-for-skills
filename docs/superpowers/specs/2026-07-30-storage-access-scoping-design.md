# Scoping storage access to the owning user

**Date:** 2026-07-30
**Issue:** [#3](https://github.com/zhangtravis/shazam-for-skills/issues/3) — Fix unscoped video-clips storage read policy
**Status:** Implemented 2026-07-30 — migration 0004, tests 7–12 in `scripts/test/rlsIsolation.test.ts`
**Author:** Travis (design session with Claude)

Read `docs/superpowers/specs/2026-07-29-rls-policies-design.md` first. That spec scoped reads
of the four *tables*. This one scopes access to the *objects those tables point at*, and reuses
its helper functions rather than inventing a parallel set.

Scope grew during the design session. The issue as filed covers `video-clips` reads only; this
spec additionally covers `rendered-frames` reads (identical defect, same file, same footage)
and client writes (`0002`'s `attempt/` INSERT policy). After this lands, no policy created by
`0002` survives.

---

## Problem

`0003_rls_policies.sql` made `video_clips` rows owner-scoped: user A's attempt row is invisible
to user B. But `0002_storage_policies.sql` still grants a blanket read on both buckets:

```sql
create policy "anon can read video clips"
  on storage.objects for select to anon, authenticated
  using (bucket_id = 'video-clips');
```

The row is hidden. The MP4 it points at is not. Any signed-in user who guesses or obtains a
path can download any other user's attempt video, which is footage of a person's body.
Hiding the pointer is not hiding the data.

`rendered-frames` carries the identical policy and holds skeleton-overlay stills derived from
that same footage, so it is the same defect in the same file.

### The write side of the same file

`0002` also grants any signed-in client INSERT anywhere under the `attempt/` prefix:

```sql
create policy "anon can upload attempt clips"
  on storage.objects for insert to anon, authenticated
  with check (bucket_id = 'video-clips' and (storage.foldername(name))[2] = 'attempt');
```

There is no user in the path, so the prefix check is the *only* constraint — a signed-in
client may write to any attempt path in the bucket.

One nuance, written during design as an open question and since **measured**: `0002` defines an
INSERT policy and no UPDATE policy anywhere, and Supabase treats an `upsert: true` overwrite of
an *existing* object as an UPDATE on `storage.objects` rather than an INSERT. Running the tests
before the migration confirmed it — overwriting another user's existing object was already
denied, while creating a new object at an arbitrary `attempt/` path succeeded. So the reachable
hole was object *creation*, not overwriting.

This design never depended on the answer, since it removes client write access entirely, and
the tests assert both behaviors directly rather than reasoning about which mechanism denies.

### Why the obvious fixes do not exist

A `storage.objects` policy can only match on `bucket_id`, `name` (the object path), and
`owner`.

- **`owner` is unusable.** The v2 design has uploads arriving by signed upload URL
  (`docs/design/README.md`, steps 2–3) or by the service key. Neither carries the end user's
  identity into `storage.objects.owner`.
- **`name` has no user in it.** `supabase-client/src/paths.ts` builds
  `<skill>/<role>/<filename>`. There is no user segment for a policy to compare against
  `auth.uid()`.

So there is nothing on the storage row itself to scope on.

### What unlocks it

Both buckets already embed a database key in the path — just not a user id:

| Bucket | Path | Key present |
|---|---|---|
| `video-clips` | `<skill>/<role>/<filename>` | the full path **is** `video_clips.storage_path` |
| `rendered-frames` | `<skill>/<pose_extraction_id>/<phase>.png` | segment 2 is a `pose_extractions` primary key |

A storage policy therefore does not need a user segment. It can resolve the object back to its
owning row and ask the table that already knows the answer.

### Why this is safe to land today

The only caller of these buckets is `scripts/`, on the service-role key, which carries
`BYPASSRLS`. No client application reads storage yet. Tightening these policies cannot break
anything that works today — the same window that made #2 safe to land.

---

## Decisions

| Decision | Choice | Why |
|---|---|---|
| Where authorization lives | The database, via `security definer` helpers | One authorization source. A path convention and a policy that must agree are two sources that can drift |
| How an object resolves to an owner | `video_clips.storage_path = name`; `pose_extractions.id` from path segment 2 | Both already exist. No path change, no code change, no data migration |
| Reference clip reads | Any authenticated user | Curated shared data. Both new helpers call `0003`'s `can_read_clip`, so the rule is not restated and cannot drift |
| Roles on the new policies | `authenticated` only, dropping `anon` | Consistent with `0003`. Anon has no `auth.uid()` so it would read nothing regardless, and signed URLs bypass RLS by signature, so the v2 download flow is unaffected |
| Client writes | Dropped entirely. No INSERT, UPDATE, or DELETE policy on `storage.objects` | Identical to `0003`'s stance on tables: an absent policy denies by construction, not by a rule someone must remember. One sentence now covers rows and objects alike |
| How uploads still work | Service-key-minted signed upload URLs | Already what `docs/design/README.md` steps 2–3 specify. A signed URL is authorized by its signature, not by RLS, so removing the policy does not remove the upload path |
| Test location | Extend `scripts/test/rlsIsolation.test.ts` | See § Testing. A second live test file would race the existing prefix sweep |

### Rejected, and why

**A user segment in the path** — `<skill>/attempt/<user_id>/<file>`, matched with
`(storage.foldername(name))[3] = auth.uid()::text`. Changes `videoClipPath`'s signature and
every caller, makes reference and attempt paths structurally asymmetric, and creates exactly
the second convention this design set out to avoid. It also does nothing for `rendered-frames`,
whose path has no user segment to add without inventing one.

**Deny all client SELECT; serve everything through API-minted signed URLs.** The strictest
posture, and the one the issue comment originally leaned toward. Rejected *for now* on
timing, not on merit: the API service does not exist (`STATE.md` § Not built yet), so the
guarantee would move into unwritten code and the acceptance test could only prove "nobody can
read" rather than "only the owner can". These are not exclusive — if the API later mints every
URL anyway, this design's policies become a redundant second layer rather than something to
undo.

Note the asymmetry with writes, which *are* denied outright: the arguments differ because the
situations differ. Denying reads would leave the owner-scoping rule untested until the API
exists. Denying writes tests fine today — "no client may write" is directly assertable — and
`0003` already made exactly that call for the four tables, so allowing client writes to objects
while denying them to rows would be the inconsistent choice.

**Scoping INSERT by owner, symmetric with the read design.** A `can_write_clip_path` helper
requiring the target path to match a caller-owned `video_clips` row. Coherent, and it would
preserve direct client upload without the API minting a URL. Rejected because it only works if
the row is created before the upload — which means the API is already in the request — and an
API that is already creating the row can mint a signed upload URL just as cheaply. It would
also need an accompanying UPDATE policy or `upsert: true` over one's *own* object would break.
That is two more policies and a third helper to keep a capability nothing is asking for.

---

## Migration `0004_storage_access_scoping.sql`

Supersedes **all three** policies in `0002_storage_policies.sql` by header comment. `0002` is
**not edited** — `CLAUDE.md` forbids editing an applied migration, and `0003` set the
precedent of superseding in prose. After this migration, no policy created by `0002` remains
in the database.

### Helpers

Same four properties as `0003`'s helpers, for the same reasons documented there:
`security definer` (so a storage policy is not coupled to `video_clips`' own table policy),
`stable`, a pinned `search_path`, and `revoke all from public` + `grant execute to
authenticated`.

```sql
public.can_read_clip_path(object_path text) -> boolean
  exists (select 1 from video_clips
          where storage_path = object_path
            and public.can_read_clip(id))

public.can_read_frame_path(object_path text) -> boolean
  case when <segment 2 matches a uuid> then
    exists (select 1 from pose_extractions
            where id = segment2::uuid and public.can_read_clip(clip_id))
  else false end
```

**Both helpers delegate to `0003`'s existing `public.can_read_clip(uuid)`** rather than
restating `role = 'reference' or user_id = auth.uid()`. That is the whole point of the
approach: the reference-vs-owner rule is written once, so a future change to who may read a
clip moves storage visibility with it automatically. Each new helper adds only the part that
is genuinely new — how to get from an object path back to a clip id.

**The `case` is load-bearing.** A bare `((storage.foldername(name))[2])::uuid` on a malformed
object name raises `22P02` and errors the caller's entire query. A regex guard in a `where`
clause is not sufficient — Postgres does not guarantee `where` clause evaluation order.
`case` is guaranteed to evaluate only the matching branch.

### Policies

```sql
drop policy if exists "anon can read video clips" on storage.objects;
create policy "read reference or own video clips"
  on storage.objects for select to authenticated
  using (bucket_id = 'video-clips' and public.can_read_clip_path(name));

drop policy if exists "anon can read rendered frames" on storage.objects;
create policy "read frames for readable extractions"
  on storage.objects for select to authenticated
  using (bucket_id = 'rendered-frames' and public.can_read_frame_path(name));
```

The `drop` statements use the exact policy names from `0002`. `drop policy if exists` +
`create policy` keeps the file re-runnable, matching `0002` and `0003`.

### Writes

```sql
drop policy if exists "anon can upload attempt clips" on storage.objects;
-- No replacement, and none for update or delete either.
```

This is a drop with no create, which will look like an omission to a future reader, so the
migration says why inline: under RLS an absent policy denies, so client writes become
impossible by construction rather than by a rule someone has to remember. It is the same
reasoning and the same wording as `0003`'s header, now extended from rows to objects.

Uploads continue to work because a signed upload URL is authorized by its signature rather
than by RLS. The service-role key mints it (`docs/design/README.md` step 2) and the phone PUTs
directly to Storage (step 3). `scripts/`'s existing `uploadObject` calls are unaffected for the
same reason `0003` did not disturb them: the service-role key carries `BYPASSRLS`.

After this migration the whole system holds one rule with no exceptions — **every write, to a
row or to an object, goes through the service key.**

### Index

```sql
create index if not exists video_clips_storage_path_idx on video_clips(storage_path);
```

`can_read_clip_path` looks up by `storage_path` once per candidate object row, and
`0001_schema.sql` indexes only `(skill, label)` and `(skill, role)`.

Non-unique deliberately. Nothing today enforces one `video_clips` row per `storage_path` —
`0001_schema.sql` has no such constraint and `SupabaseStore.createVideoClip` does not dedupe —
so duplicates are reachable, and adding a unique index could fail against existing live data.
The helper is an `exists`, not an `all`: if two rows share a path and either is readable, the
object is readable. Worth knowing, but not a new hole — both rows would have to point at the
same bytes for it to matter, and a reference row already grants everyone that path anyway.

---

## Testing

### Why the assertions go in the existing file

`scripts/` has no `vitest.config.ts`, so Vitest's default applies and test *files* run in
parallel workers. `rlsIsolation.test.ts`'s `sweepStaleTestData()` deletes everything matching
`rls-test-%` in its `afterAll`. A second live test file creating its own `rls-test-` fixtures
would be raced by that sweep — the exact hazard the 2026-07-30 session note warns the other
developer about, except self-inflicted inside a single `npm test` run.

Extending the existing file gives one seeding pass, one sweep, and one set of auth users.
The alternative — a new file plus `fileParallelism: false` — adds config and doubles live-DB
seeding cost to buy a split that is not yet earning anything.

### Fixtures

`seedUser` additionally uploads a few bytes (service key) at
`videoClipPath(SKILL, 'attempt', '<label>.mp4')`. `beforeAll` uploads one object at the
reference clip's path and one `rendered-frames` still under user A's extraction id.

### Assertions — a new `describe('storage object isolation')`

| # | Assertion | Covers |
|---|---|---|
| 1 | A can `createSignedUrl` **and** `download` its own attempt object | Control: a blanket-deny regression must not pass |
| 2 | B signing or downloading **A's** attempt object errors | Acceptance box 2 |
| 3 | Both A and B can sign the reference object | Acceptance box 3 |
| 4 | B cannot sign A's `rendered-frames` still; A can | The second bucket |
| 5 | A cannot upload a **new** object under `attempt/` | Writes: the INSERT path |
| 6 | A cannot overwrite **B's existing** attempt object, and B's bytes are unchanged afterward | Writes: the upsert path, verified by content |

Assertion 1 mirrors the guard already used in existing test 4 ("Control: A's own rows ARE
visible, so a blanket denial does not pass"). Both `createSignedUrl` and `download` are
asserted because the acceptance criterion names signing while `SupabaseStore.downloadObject`
uses download, and each hits a different Storage endpoint.

Assertions 5 and 6 are split because they exercise different `storage.objects` operations —
creating an object is an INSERT, overwriting one is an UPDATE — and this design removes both
policies. 6 re-reads the object with the service key and asserts B's original bytes survive.
Asserting on returned bytes rather than on an error code is deliberate: a write that is
silently dropped and a write that errors both leave B's file intact, and it is the file
being intact that the issue actually cares about. A returned error alone would not prove it.

Each user's fixture object therefore holds distinguishable content (`attempt-a` / `attempt-b`)
so an overwrite is detectable at all.

### Cleanup

The existing `afterAll` extends with `storage.remove()` for this run's objects, plus a
prefix sweep of `rls-test-*` folders in both buckets alongside the existing table sweep.
Ordering and per-step error wrapping follow the pattern already established in that file.

---

## Documentation to update

| File | Change |
|---|---|
| `STATE.md` | Remove the unscoped-bucket entry from § Blocked / needs a human; add the verifying command to § Works today |
| `SESSION-NOTES.md` | New entry, with "What this means for you" |
| `docs/ARCHITECTURE.md` § Storage | The bucket table still says "Only the `attempt/` prefix is anon-writable" — after this, nothing is |
| `supabase-client/src/paths.ts` | Header comment makes the same stale claim about the anon INSERT policy |

---

## Out of scope, and still open afterwards

- **Whether `0001` and `0002` fully match the live schema.** Unverified since 2026-07-29. What
  is directly measured is RLS state on the four tables, and after this change the three
  `storage.objects` policies. Everything else in those two migrations is still assumed.
- **Migrations are still applied by hand** in the Supabase Studio SQL editor (issue #5,
  deferred alongside CI).

## Steps that need a human

`0004_storage_access_scoping.sql` must be pasted into the Supabase Studio SQL editor and run
before `npm test --workspace scripts` will pass. There is no migration CLI configured.

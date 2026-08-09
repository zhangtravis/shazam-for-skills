-- Reasserts 0004's storage scoping and removes the policies that were
-- silently defeating it. Reopens issue #3, which was closed on the belief
-- that 0004 had settled it.
--
-- WHAT WAS ACTUALLY LIVE (pg_policies on storage.objects, measured
-- 2026-08-08): all NINE of the following, at once.
--
--   0004's two policies          - present and correct, `to authenticated`
--   0002's three policies        - ALSO present, `to anon, authenticated`
--   four hackathon-era policies  - for buckets that no longer exist
--
-- RLS policies are PERMISSIVE by default, which means they OR together.
-- Access is granted if ANY policy allows it. 0004 therefore never restricted
-- anything by adding its own policy; it only restricted by DROPPING 0002's.
-- With 0002's three policies back in place, `bucket_id = 'video-clips'` with
-- no further predicate re-granted every signed-out caller full read.
--
-- HOW THEY CAME BACK: 0002 is written to be re-runnable (`drop policy if
-- exists` + `create policy`), so replaying it faithfully recreates all three
-- anon grants. It has no knowledge of 0004's policy names, so it leaves those
-- untouched. Any `db push` or manual replay that reran 0002 after 0004
-- resurrected the hole while leaving every sign that 0004 had been applied.
-- The two migrations are individually correct and mutually destructive when
-- replayed out of order.
--
-- MEASURED IMPACT before this migration: an anon client holding only the
-- publishable key (which ships in the app) could list `video-clips` at the
-- root, walk to `<skill>/attempt/`, read back real filenames, and mint a
-- signed URL for any of them. One SELECT policy on storage.objects governs
-- both listing and fetching, so there was no guess-the-filename barrier.
-- Verified by scripts/test/rlsIsolation.test.ts tests 8, 10 and 11.
--
-- WHY DROPPING THE ANON GRANTS BREAKS NOTHING: uploads are authorized by
-- signature, not RLS (api/ mints a signed upload URL on the service key, the
-- phone PUTs to it - docs/design/README.md steps 2-3). Every server-side path
-- uses the service key, which carries BYPASSRLS. app/ holds no Supabase
-- client at all. Confirmed by grep: the only anon-key caller in the repo is
-- scripts/auditRlsState.ts, a diagnostic.

-- ------------------------------------------------- the live hole (0002)
--
-- These are the three 0004 intended to drop. Dropping them here rather than
-- re-running 0004 keeps this reversible in one file and leaves 0004 intact,
-- per CLAUDE.md's rule against editing an applied migration.

drop policy if exists "anon can read video clips" on storage.objects;
drop policy if exists "anon can read rendered frames" on storage.objects;
drop policy if exists "anon can upload attempt clips" on storage.objects;

-- ------------------------------------------------- dead weight
--
-- `user-attempts`, `pipeline-outputs` and `reference-videos` are buckets from
-- the archived ../shazam hackathon build. `select id from storage.buckets`
-- returns only video-clips and rendered-frames, so these four policies match
-- nothing today. Dropped so the next person reading pg_policies sees only
-- rules that can actually fire - a policy referencing a bucket that does not
-- exist is indistinguishable at a glance from one that does, and this whole
-- incident was a policy nobody realised was still live.
--
-- If either bucket is ever recreated under those names, these grants would
-- silently come back into force. That is the second reason to remove them.

drop policy if exists "anon can read user attempts" on storage.objects;
drop policy if exists "anon can archive user attempts" on storage.objects;
drop policy if exists "anon can read cached reference outputs" on storage.objects;
drop policy if exists "anon can read reference videos" on storage.objects;

-- ------------------------------------------------- reassert 0004
--
-- Recreated rather than assumed, so this file converges to the correct end
-- state from ANY starting point - including a fresh project where 0004 ran
-- cleanly, and the current one where it partially did.
--
-- The `drop policy if exists` before each create is the idempotency fix
-- STATE.md carries as in-flight: 0004 guarded 0002's names but not its own,
-- so replaying it raised `42710: policy already exists`. This file can be
-- replayed as many times as needed.
--
-- Predicates are copied verbatim from 0004. can_read_clip_path and
-- can_read_frame_path are unchanged and still installed; this does not
-- redefine them.

drop policy if exists "read reference or own video clips" on storage.objects;
create policy "read reference or own video clips"
  on storage.objects
  for select
  to authenticated
  using (bucket_id = 'video-clips' and public.can_read_clip_path(name));

drop policy if exists "read frames for readable extractions" on storage.objects;
create policy "read frames for readable extractions"
  on storage.objects
  for select
  to authenticated
  using (bucket_id = 'rendered-frames' and public.can_read_frame_path(name));

-- No INSERT, UPDATE or DELETE policy is created, deliberately. Under RLS an
-- absent policy denies, so client writes are impossible by construction
-- rather than by a convention someone has to remember. This is 0003's and
-- 0004's stance, restated here only as a comment - there is nothing to run.

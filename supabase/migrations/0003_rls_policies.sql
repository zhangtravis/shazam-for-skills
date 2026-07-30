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

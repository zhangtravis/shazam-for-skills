-- Records WHERE a reference clip came from, so a band can be built from one
-- provenance and not another, and so unvalidated clips stay findable and
-- removable in one statement (ADR 0006's "record video_clips.source so real
-- data can replace generated data later without a schema migration";
-- ADR 0011 ships generation with no validation gates at all, which makes
-- this column load-bearing rather than nice-to-have).
--
--   'synthetic' - generated in Google Flow / AI Studio / Veo. Unvalidated by
--                 anything: no biomechanical gate (#19), no real-clip holdout
--                 (#20), both deferred to v2. A band built from these is a
--                 smoke-test artifact and must not reach anyone outside the
--                 team.
--   'real'      - curated real footage. Nothing qualifies yet.
--   null        - unclassified. The 8 clips seeded from scripts/downloads/
--                 stay null DELIBERATELY: they are the previous build's
--                 user-uploaded footage, which ADR 0011 says "cannot define
--                 correct form", so labelling them 'real' would assert the
--                 opposite. Null also means the band rebuild's
--                 `source = 'synthetic'` filter excludes them with no
--                 backfill needed. See issue #39.
--
-- `generation` holds the prompt and model that produced a synthetic clip.
-- With both validation gates dropped, prompt iteration is the ONLY quality
-- loop that exists, so "which prompt produced the clips in this band" has to
-- be answerable:
--   { "prompt": "...", "model": "veo-3.1-flow", "generatedAt": "2026-08-02" }
--
-- Nullable and additive - nothing that reads video_clips today breaks.
--
-- No index here on purpose. The band rebuild filters
-- (skill, role='reference', source), and video_clips_skill_role_idx from
-- 0001_schema.sql already narrows that to a handful of rows; a further index
-- would cost write time on every attempt insert to save nothing measurable at
-- this table's size. Revisit if reference clips reach the thousands.
--
-- No GIN index on `generation` either: it is read alongside its row, never
-- searched by containment.

alter table video_clips
  add column if not exists source text
    check (source is null or source in ('synthetic', 'real')),
  add column if not exists generation jsonb;

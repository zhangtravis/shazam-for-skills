# STATE — read this first

<!-- HARD RULES (enforced by scripts/checkState.ts — run it yourself, CI is off):
     1. This file is REWRITTEN in place, never appended to. Max 60 lines.
     2. It holds only CURRENT state. History goes in SESSION-NOTES.md.
     3. Nothing enters "Works today" without the command that verified it.
     4. Never commit a conflict marker. -->

**Last updated:** 2026-08-02 · Richard's session (frontend app + api/workers, verified live;
same-day follow-up: gallery-pick + devtools/review rebuilt into a stage-by-stage debugger)

## Works today

- **The full record→upload→process loop, verified live end-to-end against the real project,
  not a mock or a dry run.** Real clip uploaded via a signed URL, `mocapWorker.ts` extracted it
  (144/144 frames), `coachWorker.ts` made a real Claude call, `GET /v1/attempts/:id` returned
  `status: "complete"` with real diffs/coachOutput/stillUrls, and the app rendered it correctly
  in-browser as the featured "JUST FINISHED" card. Gallery-pick (`expo-image-picker`) now built
  on the Record screen too.
- **`devtools/review` is now a stage-by-stage pipeline debugger**: every pipeline stage
  (extraction through diff/feedback/rendering) is its own card, with a scrubbable frame-by-frame
  skeleton-overlay player and a feature time-series chart - for existing reference clips/attempts
  (re-derived live from stored `landmarks`, no pipeline changes) AND a fresh upload
  (`POST /api/live-run`, SSE-streamed, real pipeline, persists like a real attempt). Verified
  live end-to-end: uploaded a real clip, watched all 12 stages complete over SSE, confirmed it
  re-derives identically afterward from the historical endpoint. See SESSION-NOTES.md for detail.
- All 6 migrations (`0001`-`0006`) applied and tracked by the Supabase CLI (`supabase migration
  list --db-url ...`). `0004` needed `migration repair` (not idempotent for its own policies -
  worked around, not fixed). pgmq needed its own dashboard flow, not "Exposed schemas" - see
  `0006`'s corrected header.
- `api`/`workers`/`app` typecheck clean, 187 tests across 6 workspaces, incl. regression coverage
  for 3 real bugs found by exercising the code (`652cbcc`/`63ab4dd`). `devtools-review` typechecks
  clean (`npm run typecheck --workspace devtools-review`); no test suite of its own, hand-verified
  in-browser instead.
- `pipeline` → 121 passing; `coach` → 18; `supabase-client` → 7.
- Two new `.claude`/`.agents` skills installed (`npx skills add supabase/agent-skills`).

## Not built yet

Auth · the Python pose extractor · real Realtime push (app polls instead) · horizontal worker
scaling · `bilateral_symmetric`/`stance_handedness` laterality models · multi-sport metric/phase
system (still hardcoded to basketball) · the live scrubbable skeleton-overlay video player (old
app had it; still cut - needs a new API endpoint exposing raw `pose_extractions.landmarks`, which
no endpoint returns today, plus a new RN canvas/SVG overlay synced to `expo-video` playback -
real backend + frontend work, not attempted this pass). Gallery-pick fallback is now built
(`app/app/index.tsx`'s "Library" button, `expo-image-picker`).

## In flight

- `0004_storage_access_scoping.sql`'s own policies aren't idempotent (see above) - a small
  follow-up migration adding the missing `drop policy if exists` would let `db push` replay
  cleanly without needing `migration repair` again.
- Multi-sport generalization still not started.
- `scripts` test suite still has one pre-existing failure: `rlsIsolation.test.ts` needs
  `SUPABASE_PUBLISHABLE_KEY` in `scripts/.env`, not set.

## Blocked / needs a human

- Nothing right now - the migration/pgmq blocker from earlier this session is resolved.
- Longer-term: real migrations-in-CI (#5) still doesn't exist; `db push --db-url` now proves the
  CLI path works against this project (needs the Session pooler host, not the IPv6-only direct
  connection - this network has no outbound IPv6), so that's a real option when CI comes back.

## Process

Work lands on `main` directly (`docs/decisions/0008-*.md`). CI is disabled — `npm test
--workspace pipeline` and `npm run check-state --workspace scripts` are the only gates.

## Where truth lives

| Question | File |
|---|---|
| What is the architecture? | `docs/ARCHITECTURE.md` |
| What does the v2 system look like, and what's still interim? | `docs/design/README.md`, `docs/decisions/0010-*.md` |
| How does the pose math work? | `docs/PIPELINE.md` |
| Why was X decided? | `docs/decisions/NNNN-*.md` |
| What is the DB schema? | `supabase/migrations/` |
| What changed recently, and why? | `SESSION-NOTES.md` |
| How do I work in this repo? | `CLAUDE.md` |

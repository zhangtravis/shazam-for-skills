# STATE — read this first

<!-- HARD RULES (enforced by scripts/checkState.ts — run it yourself, CI is off):
     1. This file is REWRITTEN in place, never appended to. Max 60 lines.
     2. It holds only CURRENT state. History goes in SESSION-NOTES.md.
     3. Nothing enters "Works today" without the command that verified it.
     4. Never commit a conflict marker. -->

**Last updated:** 2026-08-02 · merge of Richard's session (app/api/workers, verified live;
same-day follow-up: gallery-pick + devtools/review rebuilt) and Travis's session (extractor/, RLS)

## Works today

- **The full record→upload→process loop, verified live end-to-end against the real (shared)
  Supabase project, not a mock.** Real clip uploaded via a signed URL, `mocapWorker.ts` extracted
  it, `coachWorker.ts` made a real Claude call, `GET /v1/attempts/:id` returned `status:
  "complete"` with real diffs/coachOutput/stillUrls, and the app rendered it correctly in-browser.
  Gallery-pick (`expo-image-picker`) now built on the Record screen too.
- **All 6 migrations (`0001`-`0006`) are applied on the shared project and tracked by the Supabase
  CLI** (`supabase migration list --db-url ...`) - supersedes any earlier note about `0005`/`0006`
  needing manual application.
- **`devtools/review` is now a stage-by-stage pipeline debugger**, not a read-only viewer: every
  stage (extraction through diff/feedback/rendering) is its own card, with a scrubbable
  frame-by-frame skeleton-overlay player, a feature time-series chart, and a real per-stage
  visual (yaw compass / skeleton-overlaid stills via client-side `grabStill`) for both Reference
  clips and Attempts, plus a fresh live upload (`POST /api/live-run`, SSE-streamed, persists like
  a real attempt). Verified live end-to-end, then given a real code-review pass (type-safe
  `runStages` return value, extension allowlist, fail-fast on a missing reference band, guarded
  upload size, every frontend loader shows real errors instead of hanging). See SESSION-NOTES.md.
- **`extractor/` exists (Python, ADR 0002, MediaPipe native)** — emits `extract.html`'s exact
  `FrameLandmarks` JSON shape, `.venv/bin/pytest` → 9 passing. **Not yet wired into `workers/`**
  (still uses the Playwright/browser harness). **Never run it on footage with a person in it** -
  see `extractor/README.md` for why. `npm run fetch-model --workspace scripts` downloads the 9MB
  pose model, clearing "nothing can extract poses on a fresh clone."
- **RLS live on all four tables, storage owner-scoped in both buckets** - verified 2026-07-30 on
  Travis's machine only, not independently re-verified since.
- `api`/`workers`/`app` typecheck clean, 187+ tests across workspaces incl. regression coverage
  for 3 real bugs found by exercising the code (`652cbcc`/`63ab4dd`). `devtools-review` typechecks
  clean, no test suite of its own (hand-verified in-browser). `pipeline` → 121; `coach` → 18;
  `supabase-client` → 7.

## Not built yet

Auth · real Realtime push (app polls) · horizontal worker scaling · wiring `extractor/` into
`workers/` (exists, not connected - swap waits on #12) · reference generation (#18, designed, no
code) · `bilateral_symmetric`/`stance_handedness` · multi-sport · the live scrubbable
skeleton-overlay video player (needs raw `pose_extractions.landmarks` exposed via a new endpoint +
a new RN overlay - `devtools/review`'s new scrub player is a vanilla-JS proof of concept).

## In flight / needs a human

- Whether the 8 already-seeded reference clips are permitted as reference data is **unresolved**
  (2026-07-30 decision: reference data starts from scratch, prior user-uploaded footage isn't
  reference-grade) - the live tolerance band is currently built from those clips anyway.
- `0004_storage_access_scoping.sql`'s own policies aren't idempotent for themselves - worked
  around via `migration repair`, not fixed; a small follow-up migration would let `db push` replay
  cleanly.
- Travis's machine has no reference clips / `scripts/.env` - `extractor/` unverified there against
  real footage, and `rlsIsolation.test.ts` can't run there (needs `SUPABASE_PUBLISHABLE_KEY`).
- Multi-sport generalization not started. Real migrations-in-CI (#5) still doesn't exist.

## Process

Work lands on `main` directly (ADR 0008). CI is disabled — `npm test --workspace pipeline` and
`npm run check-state --workspace scripts` are the only gates.

## Where truth lives

| Question | File |
|---|---|
| What is the architecture? | `docs/ARCHITECTURE.md` |
| How does the pose math work? | `docs/PIPELINE.md` |
| Why was X decided? | `docs/decisions/NNNN-*.md` |
| What is the DB schema? | `supabase/migrations/` |
| What changed recently, and why? | `SESSION-NOTES.md` |
| What is assigned and open? | GitHub Issues (`gh issue list --milestone v1`) |
| How do I work in this repo? | `CLAUDE.md` |

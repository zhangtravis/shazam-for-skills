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
**Last updated:** 2026-08-02 · Richard's app/api/workers session + Travis's extractor session

## Works today

- **A real, local end-to-end app loop, verified in the browser against real Supabase data**:
  new `api/` (Fastify), `workers/` (mocapWorker + coachWorker, pgmq-backed), `app/` (Expo) —
  three named interim substitutions (no auth, Playwright not Python, polling not Realtime),
  see ADR 0010. Verified via `expo start --web`: real signed-URL stills, real metrics, real
  coach text, real drills — screenshotted, not just typechecked.
- `npm test --workspace api` → 8 passing (mocked store, Fastify `inject()`); `workers` → 3;
  `pipeline` → 121; `coach` → 18; `supabase-client` → 7. `api`/`workers`/`app` typecheck clean.
- `scripts/browserExtraction.ts` (new): browser-harness bootstrap shared by `analyzeAttempt.ts`,
  `extractReferencePoses.ts`, and `mocapWorker.ts`. Re-verified with a real `--dry-run`.
- Full attempt loop: `npx tsx analyzeAttempt.ts <label> --dry-run` from `scripts/`.
- `extractor/` (new, Python, ADR 0002): MediaPipe native extraction emitting `extract.html`'s
  exact JSON shape — `.venv/bin/pytest` → 9 passing. **Never run on footage with a person.**
- `npm run fetch-model --workspace scripts` downloads the 9MB pose model (both paths verified).
  This clears the long-standing "nothing can extract poses on a fresh clone" blocker.
- **RLS live on all four tables**, storage owner-scoped in both buckets — `npm test --workspace
  scripts` → 12 passing, verified 2026-07-30 on Travis's machine only.

## Not built yet

Auth · real Realtime push (app polls) · horizontal worker scaling · reference generation ·
`bilateral_symmetric`/`stance_handedness` · multi-sport metric/phase system (still hardcoded to
basketball) · gallery-pick fallback and the scrubbable skeleton-overlay player

## In flight

- **Two migrations need manual application before record→process is live**:
  `0005_attempt_processing_status.sql`, then `0006_queues.sql` (needs `pgmq` enabled +
  `pgmq_public` exposed in the dashboard FIRST — see that file's header). Until then
  `POST /v1/attempts` 500s; every read-only endpoint already works.
- **`extractor/` is not wired into `workers/`.** `mocapWorker.ts` still uses the browser harness.
  The swap waits on #12's metric-level comparison (ContractMetrics delta vs. band width).
- **Reference generation (#18)** — designed, no code. Both gates dropped from v1 (#19, #20 → v2).
- **One extraction runtime (#38)** — `ARCHITECTURE.md` now matches ADR 0001; `extract.html` and
  `staticServer.ts` are transitional.
- Multi-sport generalization still not started.

## Blocked / needs a human

- **Whether the 8 seeded reference clips are permitted as reference data is unresolved.** The
  2026-07-30 decision says reference data starts from scratch and the previous build's
  user-uploaded footage is not reference-grade. The live band is built from those clips.
- **Travis's machine has no reference clips and no `scripts/.env`** — so the Python extractor is
  unverified against real footage, and `rlsIsolation.test.ts` cannot run.
- Apply migrations `0005`/`0006` via Studio, then re-verify the live loop with `curl`.
- Migrations are applied by hand generally (#5, deferred with CI).
- **No Google AI Studio / Veo billing.** Flow generates clips free in a browser, so this blocks
  only an API-driven generator, not v1.
- **Apple Developer account is available, Google OAuth is not** — bears on #4 and #8.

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

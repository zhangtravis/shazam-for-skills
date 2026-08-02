# STATE — read this first

<!-- HARD RULES (enforced by scripts/checkState.ts — run it yourself, CI is off):
     1. This file is REWRITTEN in place, never appended to. Max 60 lines.
     2. It holds only CURRENT state. History goes in SESSION-NOTES.md.
     3. Nothing enters "Works today" without the command that verified it.
     4. Never commit a conflict marker. -->

**Last updated:** 2026-08-02 · Richard's session (frontend app + api/workers)

## Works today

- **A real, local end-to-end app loop, verified in the browser against real Supabase data**:
  new `api/` (Fastify), `workers/` (mocapWorker.ts + coachWorker.ts, pgmq-backed), and `app/`
  (Expo) — three named interim substitutions (no auth, Playwright not Python, polling not
  Realtime), see `docs/decisions/0010-*.md`. `app/session` verified end-to-end via
  `expo start --web`: real signed-URL stills, both sides skeleton-overlaid, real metrics,
  real coach text, real resolved drills — screenshotted, not just typechecked.
- `api/` unit-tested against a mocked store (`npm test --workspace api` → 8 passing,
  Fastify `inject()`, no real server needed); `workers/test/queueLoop.test.ts` → 3 passing.
  All three typecheck clean (`npx tsc --noEmit -p api|workers|app`).
- **Not yet verified live**: the actual record→upload→process loop through `api/`+`workers/` —
  blocked on two migrations needing manual application (see Blocked, below). Everything
  downstream of a manual `submit` call is code-complete and typechecked, not yet proven with a
  real queued job.
- `scripts/browserExtraction.ts` (new): the browser-harness bootstrap, previously duplicated
  between `analyzeAttempt.ts`/`extractReferencePoses.ts`, now shared by both plus
  `mocapWorker.ts`. Re-verified via a real `analyzeAttempt.ts --dry-run` run after the refactor.
- Full attempt loop (extract → canonicalize → laterality → validity → diff → coach → stills):
  `npx tsx analyzeAttempt.ts <label> --dry-run` from `scripts/`.
- `pipeline` → `npm test --workspace pipeline` → 121 passing; `coach` → 18 passing;
  `supabase-client` → 7 passing. `pipeline`/`scripts`/`api`/`workers`/`app` typecheck clean.

## Not built yet

Auth · the Python pose extractor · real Realtime push (app polls instead) · horizontal worker
scaling · `bilateral_symmetric`/`stance_handedness` laterality models · multi-sport metric/phase
system (still hardcoded to basketball) · gallery-pick fallback and the live scrubbable
skeleton-overlay video player (old app had both; cut for this pass, see `app/`'s own notes)

## In flight

- **Two migrations need manual application before the new record→process loop is live**:
  `0005_attempt_processing_status.sql` (straightforward) and `0006_queues.sql` (needs the
  `pgmq` extension enabled + `pgmq_public` schema exposed in the dashboard FIRST — see that
  file's header for exact steps). Until then, `POST /v1/attempts` 500s on the missing column;
  every read-only endpoint (skills, reference clips, attempt history) already works.
- Multi-sport generalization still not started (unchanged from last session).
- `scripts` test suite still has one pre-existing failure: `rlsIsolation.test.ts` needs
  `SUPABASE_PUBLISHABLE_KEY` in `scripts/.env`, not set.

## Blocked / needs a human

- Apply `supabase/migrations/0005_attempt_processing_status.sql` and `0006_queues.sql` (dashboard
  steps first, see its header) via Studio, then re-verify the live loop with `curl` before
  trusting it end-to-end.
- Migrations still applied by hand generally (#5, deferred with CI).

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

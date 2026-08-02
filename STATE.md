# STATE — read this first

<!-- HARD RULES (enforced by scripts/checkState.ts — run it yourself, CI is off):
     1. This file is REWRITTEN in place, never appended to. Max 60 lines.
     2. It holds only CURRENT state. History goes in SESSION-NOTES.md.
     3. Nothing enters "Works today" without the command that verified it.
     4. Never commit a conflict marker. -->

**Last updated:** 2026-08-02 · Richard's session (frontend app + api/workers, verified live)

## Works today

- **The full record→upload→process loop, verified live end-to-end against the real project,
  not a mock or a dry run.** Real clip uploaded via a signed URL, `mocapWorker.ts` extracted it
  (144/144 frames), `coachWorker.ts` made a real Claude call, `GET /v1/attempts/:id` returned
  `status: "complete"` with real diffs/coachOutput/stillUrls, and the app rendered it correctly
  in-browser (`expo start --web`, screenshotted) as the featured "JUST FINISHED" card.
- All 6 migrations (`0001`-`0006`) are applied and, for the first time, tracked by the Supabase
  CLI (`supabase migration list --db-url ... ` shows all 6 applied) - previously always pasted
  into Studio by hand with no tracking. `0004` needed `migration repair` (it wasn't idempotent
  for its own policies, only 0002's old ones - not fixed, just worked around; worth a real fix
  later). pgmq needed its own dashboard flow, not the generic "Exposed schemas" setting - see
  `0006`'s corrected header comment.
- `api`/`workers`/`app` all typecheck clean and have real test coverage - 187 tests total across
  6 workspaces as of this session, including regression coverage for 3 real bugs found by
  actually exercising the code (see `652cbcc`/`63ab4dd` for what and why): a history-list bug
  that silently nulled out every attempt but the newest, a worker that could leave an attempt
  stuck in `'analyzing'` forever with no error surfaced, and both workers' `main()` running
  unconditionally on import.
- `pipeline` → 121 passing; `coach` → 18; `supabase-client` → 7.
- Two new `.claude`/`.agents` skills installed (`npx skills add supabase/agent-skills`) - useful
  for any future Supabase-touching session, see their own SKILL.md files.

## Not built yet

Auth · the Python pose extractor · real Realtime push (app polls instead) · horizontal worker
scaling · `bilateral_symmetric`/`stance_handedness` laterality models · multi-sport metric/phase
system (still hardcoded to basketball) · gallery-pick fallback and the live scrubbable
skeleton-overlay video player (old app had both; cut for this pass, see `app/`'s own notes)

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

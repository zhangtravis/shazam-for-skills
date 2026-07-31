# STATE — read this first

<!-- HARD RULES (enforced by scripts/checkState.ts — run it yourself, CI is off):
     1. This file is REWRITTEN in place, never appended to. Max 60 lines.
     2. It holds only CURRENT state. History goes in SESSION-NOTES.md.
     3. Nothing enters "Works today" without the command that verified it.
     4. Never commit a conflict marker. -->

**Last updated:** 2026-07-31 · Richard's session

## Works today

- Full attempt loop, real Supabase writes, real video: extract → canonicalize → laterality →
  validity → diff against the pooled reference band → coach → render flaw-callout stills →
  persist — `npx tsx analyzeAttempt.ts free-throw-right` (no `--dry-run`), verified via a real
  run against the live project, output checked in `devtools/review`
- `coach/` (new workspace): real Claude call + deterministic fallback, ported from the archived
  build — `npm test --workspace coach` → 18 passing, 4 files
- `devtools/review` (new): local UI for browsing reference clips + attempts against live data,
  verified in a real browser (skeleton-overlay stills render correctly) — `npm run start
  --workspace devtools-review`, http://localhost:4500
- `pipeline/` — `npm test --workspace pipeline` → 109 passing, 14 files (coachOutput tests moved
  to `coach/`; gained `keyEventsSmoothingBoundary.test.ts` from Travis)
- All four workspaces typecheck — `npx tsc --noEmit` clean in `pipeline`, `coach`,
  `supabase-client`, `scripts`, `devtools/review`
- `npm install` from root → 0 vulnerabilities

## Not built yet

API service · both workers · both pgmq queues · the Expo app · auth · the Python pose extractor ·
reference generation · `bilateral_symmetric`/`stance_handedness` laterality models · multi-sport
metric/phase system (still hardcoded to basketball's six metrics + four phase names — next up)

## In flight

- **Real Claude coaching is unverified — `ANTHROPIC_API_KEY` in `scripts/.env` returns 401
  Invalid authentication credentials.** The real run above degraded to fallback correctly (no
  crash, logged loudly), so the *plumbing* is proven, but the actual coaching text quality —
  the reason `coach` got ported — is not yet judged by anyone. Needs a valid key.
- Multi-sport generalization (#9/#10's sibling concern) not started: `ContractMetrics`, the four
  phase names, and `checkAttemptValidity`'s wrist-raise assumption are still basketball-specific.
- Worth a look, not yet investigated: the 8 newly-seeded reference clips (mixed camera angles,
  first non-lab-condition footage) resolve laterality to `left` for 3 of 8 and `right` for 5 of
  8 — plausibly correct (different people, different angles) but unconfirmed by rendering, unlike
  the original two clips.
- **30 open issues** as of last session: 23 in `v1`, 1 in `v1.5`, 6 in `v2`.

## Blocked / needs a human

- **`ANTHROPIC_API_KEY` needs a valid value** — see "In flight" above.
- Migrations are applied by hand in the Supabase Studio SQL editor. No CLI or DB credentials
  configured. Issue #5, deferred with CI.
- Whether `0001_schema.sql` matches the live schema beyond RLS state is still unverified.

## Process

Work lands on `main` directly — no branches, no PRs (`docs/decisions/0008-*.md`). CI is
disabled, so `npm test --workspace pipeline` and `npm run check-state --workspace scripts` are
the only gates and you have to run them yourself.

## Where truth lives

| Question | File |
|---|---|
| What is the architecture? | `docs/ARCHITECTURE.md` |
| What does the v2 system look like? | `docs/design/README.md` (diagrams) |
| How does the pose math work? | `docs/PIPELINE.md` |
| Why was X decided? | `docs/decisions/NNNN-*.md` |
| What is the DB schema? | `supabase/migrations/` |
| What changed recently, and why? | `SESSION-NOTES.md` |
| What is assigned and open? | GitHub Issues (`gh issue list --milestone v1`) |
| How do I work in this repo? | `CLAUDE.md` |

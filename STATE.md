# STATE — read this first

<!-- HARD RULES (enforced by scripts/checkState.ts — run it yourself, CI is off):
     1. This file is REWRITTEN in place, never appended to. Max 60 lines.
     2. It holds only CURRENT state. History goes in SESSION-NOTES.md.
     3. Nothing enters "Works today" without the command that verified it.
     4. Never commit a conflict marker. -->

**Last updated:** 2026-07-30 · Travis's session

## Works today

- `pipeline/` analysis math, reference + attempt entrypoints — `npm test --workspace pipeline` → 101 passing, 13 files
- All three workspaces typecheck — `npx tsc --noEmit` clean in `pipeline`, `supabase-client`, `scripts`
- Dependencies install clean from the repo root — `npm install` → 0 vulnerabilities
- **RLS is live on all four tables**, read-only for `authenticated`, isolation proven both directions with two real auth users — `npm test --workspace scripts` → 6 passing
- `scripts/.env` credentials authenticate against the live v2 project — `npm run audit-rls --workspace scripts` (publishable key reads 0 rows, secret key sees them)

## Not built yet

API service · both workers · both pgmq queues · the Expo app · any real Claude call
(`pipeline/src/coachOutput.ts`'s `fallbackFeedback` is a deterministic stand-in) · auth ·
the Python pose extractor · reference generation

## In flight

- Nothing assigned.
- **All eight ADRs are Accepted.** 0003 (laterality) and 0005 (canonicalization) have Richard's
  sign-off, so **#9 and #10 are unblocked**. 0003 still lands before 0005.
- **31 open issues**: 24 in `v1`, 1 in `v1.5`, 6 in `v2`. `#2` (RLS policies) is closed.
  Next up: `gh issue list --label phase:0b-foundations` — `#3` is the remaining security one.

## Blocked / needs a human

- **`0002_storage_policies.sql` grants unscoped read on the whole `video-clips` bucket**
  to `anon, authenticated` → cross-user video leak once accounts exist. Issue #3, blocks Phase 3.
- **Migrations are applied by hand in the Supabase Studio SQL editor.** No CLI or DB
  credentials configured. Issue #5, deferred with CI.
- **Whether `0001_schema.sql` and `0002_storage_policies.sql` match the live schema is
  unverified.** Only RLS state on the four tables has been directly measured.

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

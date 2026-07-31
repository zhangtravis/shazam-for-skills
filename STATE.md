# STATE — read this first

<!-- HARD RULES (enforced by scripts/checkState.ts — run it yourself, CI is off):
     1. This file is REWRITTEN in place, never appended to. Max 60 lines.
     2. It holds only CURRENT state. History goes in SESSION-NOTES.md.
     3. Nothing enters "Works today" without the command that verified it.
     4. Never commit a conflict marker. -->

**Last updated:** 2026-07-31 · Richard's session

## Works today

- `pipeline/` analysis math, now including canonicalization + kinematic laterality (#9, #10)
  — `npm test --workspace pipeline` → 115 passing, 14 files
- All three workspaces typecheck — `npx tsc --noEmit` clean in `pipeline`, `supabase-client`, `scripts`
- Dependencies install clean from the repo root — `npm install` → 0 vulnerabilities
- **RLS is live on all four tables**, read-only for `authenticated`, isolation proven both directions with two real auth users — carried over from last session, not re-verified this session (no `SUPABASE_PUBLISHABLE_KEY` in this machine's `scripts/.env` yet)
- **Storage objects are owner-scoped in both buckets and no client can write to either** — same caveat as above
- `content/skills.json` declares each skill's `laterality` config (`model`/`limbSet`/`signal`/`landmark`) — no more hardcoded shooting-side function

## Not built yet

API service · both workers · both pgmq queues · the Expo app · any real Claude call
(`pipeline/src/coachOutput.ts`'s `fallbackFeedback` is a deterministic stand-in) · auth ·
the Python pose extractor · reference generation · `bilateral_symmetric`/`stance_handedness`
laterality models (declared, throw if requested — nothing needs them yet)

## In flight

- **#9 (laterality) and #10 (canonicalization) are implemented and tested, not yet committed.**
  Found and fixed a real bug along the way, not just wired the ADRs as designed: a naive
  kinematic signal picked the WRONG arm on `real-clip-free-throw-right`, because an occluded
  landmark's noisy position estimate outscored the true, visible one. Fix is confidence-gating
  every signal on per-frame visibility before computing anything from it — see
  `docs/PIPELINE.md` §4.2. Confirmed by rendering the actual frames, not just re-reading the
  numbers.
- Canonicalization measurably changes nothing for today's six metrics (verified against both
  real fixtures) - value is future-proofing, not a score change. See `docs/PIPELINE.md` §4.1
  before assuming it fixed a back-view discrepancy; it didn't, because there wasn't one to fix.
- **30 open issues** as of last session: 23 in `v1`, 1 in `v1.5`, 6 in `v2`.

## Blocked / needs a human

- **Migrations are applied by hand in the Supabase Studio SQL editor.** No CLI or DB
  credentials configured. Issue #5, deferred with CI.
- **Whether `0001_schema.sql` matches the live schema is unverified.** Directly measured:
  RLS state on the four tables, and the three `storage.objects` policies. Nothing else.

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

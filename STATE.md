# STATE — read this first

<!-- HARD RULES (enforced by scripts/checkState.ts — run it yourself, CI is off):
     1. This file is REWRITTEN in place, never appended to. Max 60 lines.
     2. It holds only CURRENT state. History goes in SESSION-NOTES.md.
     3. Nothing enters "Works today" without the command that verified it.
     4. Never commit a conflict marker. -->

**Last updated:** 2026-08-01 · Richard's session

## Works today

- Full attempt loop, real Supabase writes, real video, real Claude coaching (valid key now in
  `scripts/.env`): extract → canonicalize → laterality (+ confidence gate) → validity → diff
  against the pooled reference band → coach → render flaw-callout stills — verified via
  `npx tsx analyzeAttempt.ts free-throw-woman-left2 --dry-run`, coach output judged good
  (grounded, specific, correctly prioritized the actual out-of-tolerance metric)
- Laterality signal is now `excursion` (range of motion), not `peak_height` (final position) —
  GitHub issue #9. `peak_height` had a real conceptual bug on two-handed motions: a guide arm
  can legitimately reach a higher final position than the shooting arm. `resolveLaterality` also
  now returns `confident`/`marginRatio`; `analyzeAttempt` hard-rejects a too-close-to-call clip
  (`ambiguous_laterality`, in `validity.ts`), `extractReferencePoses.ts` excludes an unconfident
  clip from the pooled band instead of silently trusting it. See `docs/PIPELINE.md` §4.2.
- Reference band re-extracted against all 8 seeded clips with the corrected signal — all 8 came
  back `lateralityConfident=true` (previously-unconfirmed left/right split is now resolved) —
  `npx tsx extractReferencePoses.ts`, `reference_bands.id=776c9ec1-83b2-47c4-8a32-52d3efbe6134`
- `coach/` (new workspace): real Claude call + deterministic fallback, ported from the archived
  build — `npm test --workspace coach` → 18 passing, 4 files
- `devtools/review` (new): local UI for browsing reference clips + attempts against live data,
  verified in a real browser (skeleton-overlay stills render correctly) — `npm run start
  --workspace devtools-review`, http://localhost:4500
- `pipeline/` — `npm test --workspace pipeline` → 110 passing, 14 files
- All four workspaces typecheck — `npx tsc --noEmit` clean in `pipeline`, `coach`,
  `supabase-client`, `scripts`, `devtools/review`
- `npm install` from root → 0 vulnerabilities

## Not built yet

API service · both workers · both pgmq queues · the Expo app · auth · the Python pose extractor ·
reference generation · `bilateral_symmetric`/`stance_handedness` laterality models · multi-sport
metric/phase system (still hardcoded to basketball's six metrics + four phase names — next up)

## In flight

- Multi-sport generalization (#9's sibling concern) not started: `ContractMetrics`, the four
  phase names, and `checkAttemptValidity`'s wrist-raise assumption are still basketball-specific.
- `CONFIDENCE_MARGIN_RATIO` (1%, in `laterality.ts`) is a starting point calibrated against a
  handful of real clips, not validated against a large clip set — revisit if a wider set of
  reference clips shows it wrong in either direction.
- Issue #37 referenced by Richard's most recent instructions but not yet obtained (no `gh` CLI
  available, repo is private, unauthenticated GitHub API 404s) — still needs a human to paste it.
- **30 open issues** as of 2026-07-31: 23 in `v1`, 1 in `v1.5`, 6 in `v2` (not re-checked today).

## Blocked / needs a human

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

# STATE — read this first

<!-- HARD RULES (enforced by scripts/checkState.ts — run it yourself, CI is off):
     1. This file is REWRITTEN in place, never appended to. Max 60 lines.
     2. It holds only CURRENT state. History goes in SESSION-NOTES.md.
     3. Nothing enters "Works today" without the command that verified it.
     4. Never commit a conflict marker. -->

**Last updated:** 2026-08-01 · Richard's session (second pass, issue #37)

## Works today

- Full attempt loop, real Supabase writes, real video, real Claude coaching: extract →
  canonicalize → laterality (+ confidence gate) → validity → diff against the pooled reference
  band → coach → render flaw-callout stills — verified via
  `npx tsx analyzeAttempt.ts free-throw-woman-left2 --dry-run`, coach output judged good
- Laterality signal is `excursion`, not `peak_height` (issue #9) — `resolveLaterality` returns
  `confident`/`marginRatio`; a too-close-to-call clip is hard-rejected (`ambiguous_laterality`)
  for a live attempt, excluded from the pooled band for a reference clip. See `docs/PIPELINE.md`
  §4.2. Reference band re-extracted with the fix — all 8 seeded clips now confident.
- **New (issue #37): per-skill laterality declarations are now validated, not trusted.**
  `pipeline/src/mirror.ts` (reusable landmark mirror), `lateralityValidation.ts` (signal-scoring
  harness), `pipeline/test/lateralityDeclarations.test.ts` (guard - fails if a skill's declared
  signal is wrong on any ground-truth clip, real or mirrored, or if its cited evidence
  (`validatedAgainstFixtures`/`worstMarginRatio` in `content/skills.json`) is stale). Proven to
  actually catch a bad declaration (reverted basketball to `peak_height` locally, guard failed
  with the exact 4/8 numbers from the issue, reverted back). Human-facing report:
  `npm run laterality-report --workspace scripts`. See `docs/decisions/0009-*.md`.
- `coach/`, `devtools/review` (both new this week): real Claude call + fallback; local QA UI —
  `npm test --workspace coach` → 18 passing; `npm run start --workspace devtools-review`
- `pipeline/` — `npm test --workspace pipeline` → 121 passing, 16 files
- `pipeline`/`scripts` typecheck clean (`npx tsc --noEmit`); `gh` CLI now installed but NOT
  authenticated — run `gh auth login` to enable issue access
- `npm install` from root → 0 vulnerabilities

## Not built yet

API service · both workers · both pgmq queues · the Expo app · auth · the Python pose extractor ·
`bilateral_symmetric`/`stance_handedness` laterality models (unimplemented, not just unvalidated
- separate from issue #37) · multi-sport metric/phase system (still hardcoded to basketball)

## In flight

- Multi-sport generalization not started: `ContractMetrics`, the four phase names, and
  `checkAttemptValidity`'s wrist-raise assumption are still basketball-specific. Issue #37's
  validation framework is ready for a second skill's ground truth once real footage exists.
- `CONFIDENCE_MARGIN_RATIO` (1%) and the new `MIN_VALIDATION_MARGIN_RATIO` (0.1%) are both
  starting points calibrated against a handful of real clips, not a large clip set.
- `scripts` test suite has one pre-existing failure unrelated to this work:
  `rlsIsolation.test.ts` needs `SUPABASE_PUBLISHABLE_KEY` in `scripts/.env`, not currently set.
- **30 open issues** as of 2026-07-31 (not re-checked today).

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

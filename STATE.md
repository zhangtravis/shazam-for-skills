# STATE — read this first

<!-- HARD RULES (enforced by scripts/checkState.ts — run it yourself, CI is off):
     1. This file is REWRITTEN in place, never appended to. Max 60 lines.
     2. It holds only CURRENT state. History goes in SESSION-NOTES.md.
     3. Nothing enters "Works today" without the command that verified it.
     4. Never commit a conflict marker. -->

**Last updated:** 2026-08-05 · Richard's session (fixed 2 bugs Travis's review found)

## Works today

- **Two bugs Travis's review found, fixed this session** (detail in SESSION-NOTES.md): `workers`
  was 7/15 red on a fresh clone (`TMP_DIR` only got created by `main()`, not by the exported job
  processors that actually need it - now self-healing, reproduced red then confirmed green);
  `rebuildReferenceBand` filtered by `source` but not laterality confidence (#9's gap reopened
  by the synthetic-ingest path) - fixed, one check for every caller now.
- **The full record→upload→process loop, verified live end-to-end against the real (shared)
  project.** Signed-URL upload → `mocapWorker.ts` 144/144 → real Claude call → `GET
  /v1/attempts/:id` = `complete`, rendered in-browser. Gallery-pick built too.
- **`devtools/review` is a stage-by-stage pipeline debugger**: per-stage cards, scrubbable
  overlay (dashes low-confidence joints instead of hiding them), feature chart, live SSE upload,
  plus a **Compare tab** (attempt vs reference, phase-locked scrub track).
- All migrations `0001`–`0007` applied via the Supabase CLI (`0004` needed `migration repair`,
  not idempotent for its own policies — worked around, not fixed).
- `pipeline` 135, `coach` 18, `api` 13, `supabase-client` 7, `reference-bands` 7, `workers` 15 -
  all passing, all typecheck clean except `api` (see "In flight").
- `extractor/` (Python, ADR 0002): MediaPipe native, `extract.html`'s JSON shape —
  `.venv/bin/pytest` → 9 passing, **240/240 frames on both first Flow clips** (7.6s/10s clip).
  Not yet diffed against the browser extractor — that is #12.
- `0007` live: all 8 pre-existing reference clips are `source=null`, excluded from the band.
  `npm run fetch-model --workspace scripts` fetches the 9MB pose model for fresh clones.
- **RLS live on all four tables**, storage owner-scoped — verified 2026-07-30, Travis's machine.
- **Tolerance bands use declared width, not clip extrema** — `mean ± clamp(K×SD, tolerance,
  ceiling)`, widths in `content/skills.json`'s `metricTolerances`. Informational `confidence`
  shown in `devtools/review`; `elbowAngle` reads `'low'`, pending #41.

## Not built yet

Auth · real Realtime push (app polls) · horizontal worker scaling · reference generation ·
`bilateral_symmetric`/`stance_handedness` · multi-sport metric/phase system (basketball-only) ·
the app's scrubbable overlay player (no endpoint exposes raw `pose_extractions.landmarks` yet)

## In flight

- **Reference generation (#18)** — ingesting now. Flow clips land in `scripts/reference-inbox/
  <skill>/` with a `.txt` prompt each. Both validation gates dropped from v1 (ADR 0011; #19/#20).
- **`extractor/` is not wired into `workers/` (#38)** — `mocapWorker.ts` still uses the browser
  harness; swap waits on #12's metric-level comparison (ContractMetrics delta vs. band width).
- `0004_storage_access_scoping.sql` is not idempotent for its own policies; a `drop policy if
  exists` follow-up would let `db push` replay without `migration repair`.
- **`npm run rebuild-band --workspace scripts [skill]`** re-derives a band without ingesting.
  Live `reference_bands` row still reflects the OLD formula — rerun to pick up `confidence` +
  the laterality filter both.
- Laterality margins are a discriminated union now (#42, closed) - narrow on `basis` before
  reading `marginRatio`. Found, not fixed: `api/test/attempts.test.ts` fails `tsc` (stale mock);
  `npm audit` → 10 moderate, transitive via `app/`'s Expo deps.

## Blocked / needs a human

- **The band is not trustworthy and attempts are self-graded (#39).** `free-throw-woman-left2` is
  both a seeded reference clip and the attempt used to verify the loop. Plumbing proven, not quality.
- **Phase detection is wrong on `real-clip-free-throw-right2` (#41)** — `setup === dip`, elbow
  read at 158.6° (true ~85°), dominant cause of the band's `elbowAngle` width. Reproduces offline.
- **Camera angle is computed, stored, ignored (#40)** — shooter-confounded, settle with one Flow
  clip pair (same prompt, two angles) before gating.
- **Generate more Flow clips** into `scripts/reference-inbox/` — 2 of 6. See
  `docs/GENERATING-REFERENCE-CLIPS.md`; portrait 9:16 only (landscape crops the raised arm).
- `rlsIsolation.test.ts` needs `SUPABASE_PUBLISHABLE_KEY` in `scripts/.env`; not set. Apple
  Developer account is available, Google OAuth is not — bears on #4 and #8.

## Process

Work lands on `main` directly (ADR 0008). CI is disabled — `npm test --workspace pipeline` and
`npm run check-state --workspace scripts` are the only gates.

## Where truth lives

See `CLAUDE.md` § Where truth lives (a second copy here is the duplication CLAUDE.md forbids).

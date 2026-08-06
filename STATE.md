# STATE — read this first

<!-- HARD RULES (enforced by scripts/checkState.ts — run it yourself, CI is off):
     1. This file is REWRITTEN in place, never appended to. Max 60 lines.
     2. It holds only CURRENT state. History goes in SESSION-NOTES.md.
     3. Nothing enters "Works today" without the command that verified it.
     4. Never commit a conflict marker. -->

**Last updated:** 2026-08-05 · Richard's queue-read fix + Travis's laterality/Compare session

## Works today

- **The full record→upload→process loop, verified live end-to-end against the real (shared)
  project.** Signed-URL upload → `mocapWorker.ts` 144/144 → real Claude call → `GET
  /v1/attempts/:id` = `complete`, rendered in-browser. Gallery-pick built too.
- **`devtools/review` is a stage-by-stage pipeline debugger**: per-stage cards, scrubbable
  overlay, feature chart, per-stage visuals, live SSE upload, plus a **Compare tab** (attempt vs
  reference side by side on one phase-locked scrub track). Overlay draws ALL landmarks, dashing
  those under 0.5 visibility — verified in-browser against the far arm it used to hide.
- All migrations `0001`–`0007` applied and tracked by the Supabase CLI. `0004` needed
  `migration repair` (not idempotent for its own policies — worked around, not fixed).
- `pipeline` 135, `coach` 18, `api` 13, `supabase-client` 7, `reference-bands` 5 passing; all
  workspaces typecheck clean. **`workers` is 7/15 RED — see "Blocked".**
- `extractor/` (Python, ADR 0002): MediaPipe native, `extract.html`'s JSON shape —
  `.venv/bin/pytest` → 9 passing, **240/240 frames on both first Flow clips** (7.6s/10s clip).
  Not yet diffed against the browser extractor — that is #12.
- `0007` live: all 8 pre-existing reference clips are `source=null`, excluded from the band.
- `npm run fetch-model --workspace scripts` fetches the 9MB pose model (fresh clones can extract).
- **RLS live on all four tables**, storage owner-scoped — `npm test --workspace scripts` → 12
  passing, verified 2026-07-30 on Travis's machine only.
- **Tolerance bands use declared width, not clip extrema** — `mean ± clamp(K×SD, tolerance,
  ceiling)`, `K = 1.0`, widths in `content/skills.json`'s `metricTolerances`. Informational
  `confidence` shown in `devtools/review`; 1 of 6 metrics (`elbowAngle`) reads `'low'`, pending #41.

## Not built yet

Auth · real Realtime push (app polls) · horizontal worker scaling · reference generation ·
`bilateral_symmetric`/`stance_handedness` · multi-sport metric/phase system (basketball-only) ·
the app's scrubbable overlay player (no endpoint exposes raw `pose_extractions.landmarks` yet)

## In flight

- **Reference generation (#18)** — ingesting now. Flow clips land in `scripts/reference-inbox/
  <skill>/` with a `.txt` prompt each. Both validation gates dropped from v1 (ADR 0011; #19/#20).
- **`extractor/` is not wired into `workers/`.** `mocapWorker.ts` still uses the browser harness;
  the swap waits on #12's metric-level comparison (ContractMetrics delta vs. band width).
- **One extraction runtime (#38)** — `extract.html`/`staticServer.ts` are transitional.
- `0004_storage_access_scoping.sql` is not idempotent for its own policies; a `drop policy if
  exists` follow-up would let `db push` replay without `migration repair`.
- **`npm run rebuild-band --workspace scripts [skill]`** re-derives a band from stored extractions
  without ingesting (`ingest-references` returns early on an empty inbox, so it cannot).
- Laterality margins are a discriminated union, not `Infinity`/`-Infinity` sentinels JSON silently
  turned into `null` (#42, closed). Narrow on `basis` before reading `marginRatio`.

## Blocked / needs a human

- **The band is not trustworthy and attempts are self-graded (#39).** `free-throw-woman-left2` is
  both a seeded reference clip and the attempt used to verify the loop. Plumbing proven, not quality.
- **Phase detection is wrong on `real-clip-free-throw-right2` (#41).** Returns `setup === dip`,
  reads setup elbow at 158.6° (true ~85°). Dominant cause of the band's `elbowAngle` width (SD 33
  vs ~10 without it). Reproduces offline from the fixture.
- **Camera angle is computed, stored, ignored (#40).** `canonical_yaw_degrees` gates nothing.
  Shooter-confounded — settle with one Flow clip pair (same prompt, two angles) before gating.
- **`workers` tests are 7/15 RED on a fresh clone.** `mocapWorker.ts:86` / `coachWorker.ts:125`
  write into `TMP_DIR` from the exported job processors, but `mkdirSync(TMP_DIR)` sits in worker
  startup (line 147/150) — masked in production, fails everywhere else. Richard's area.
- **Generate more Flow clips** into `scripts/reference-inbox/` — 2 of 6. See
  `docs/GENERATING-REFERENCE-CLIPS.md`; portrait 9:16 only (landscape crops the raised arm).
- `rlsIsolation.test.ts` needs `SUPABASE_PUBLISHABLE_KEY` in `scripts/.env`; not set.
- **Apple Developer account is available, Google OAuth is not** — bears on #4 and #8.

## Process

Work lands on `main` directly (ADR 0008). CI is disabled — `npm test --workspace pipeline` and
`npm run check-state --workspace scripts` are the only gates.

## Where truth lives

See `CLAUDE.md` § Where truth lives (a second copy here is the duplication CLAUDE.md forbids).

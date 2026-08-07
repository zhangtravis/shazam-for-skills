# STATE — read this first

<!-- HARD RULES (enforced by scripts/checkState.ts — run it yourself, CI is off):
     1. This file is REWRITTEN in place, never appended to. Max 60 lines.
     2. It holds only CURRENT state. History goes in SESSION-NOTES.md.
     3. Nothing enters "Works today" without the command that verified it.
     4. Never commit a conflict marker. -->

**Last updated:** 2026-08-07 · Richard's session (attempt extraction moved off the browser
harness onto the Python extractor - ~6.7x faster, closes a live correctness bug)

## Works today

- **Upload-to-feedback latency fixed** - `mocapWorker.ts` + `analyzeAttempt.ts` now extract via
  the Python extractor, not a per-frame-seeking browser harness (ADR 0012). **6.7x faster**
  measured on 8 real clips (215.9s → 32.2s); a full attempt is now **~23-25s end to end**. Also
  closes a live bug: references (Python) and attempts (browser) were graded by two different
  instruments. Along the way: still-rendering is now concurrent (found + fixed a real race, see
  ADR 0012); coachWorker overlaps its re-download with the Claude call. Detail: SESSION-NOTES.md.
- **App verified on a physical iPhone via Expo Go, first time** (SDK 54, down from 57 - the App
  Store ceiling). 3 real bugs fixed getting there: wrong Expo project root via `npm run start
  --workspace app` (always `cd app` first); stale root-hoisted react-native/expo breaking Metro's
  codegen; expo-file-system Blob-upload silently sending 0 bytes (SESSION-NOTES.md).
- **Light theme, on direct feedback** - off the dark "Film Room" palette, now stale by design;
  history collapsed (`AttemptSummaryRow` → modal); `errorMessageFrom` no longer leaks exceptions.
- **The full record→upload→process loop, verified live end-to-end against the real (shared)
  project.** Signed-URL upload → `mocapWorker.ts` 144/144 → real Claude call → `GET
  /v1/attempts/:id` = `complete`, rendered in-browser (now also on-device). Gallery-pick built too.
- **`devtools/review` is a stage-by-stage pipeline debugger**: per-stage cards, scrubbable
  overlay (dashes low-confidence joints instead of hiding them), feature chart, live SSE upload,
  plus a **Compare tab** (attempt vs reference, phase-locked scrub track).
- All migrations `0001`–`0007` applied via the Supabase CLI (`0004` needed `migration repair`,
  not idempotent for its own policies). `0007` live: all 8 pre-existing reference clips are
  `source=null`, excluded from the band. RLS live on all four tables, storage owner-scoped.
- `pipeline` 135, `coach` 18, `api` 13, `supabase-client` 7, `reference-bands` 7, `workers` 15 -
  all passing, typecheck clean except `api` (see "In flight"). `extractor/` (Python, ADR 0002):
  `.venv/bin/pytest` → 9 passing. `npm run fetch-model --workspace scripts` for fresh clones.
- **Tolerance bands use declared width, not clip extrema** — `mean ± clamp(K×SD, tolerance,
  ceiling)`, widths in `content/skills.json`'s `metricTolerances`. `confidence` shown in
  `devtools/review`; `elbowAngle` reads `'low'`, pending #41.

## Not built yet

Auth · real Realtime push (app polls) · horizontal worker scaling · reference generation ·
`bilateral_symmetric`/`stance_handedness` · multi-sport metric/phase system (basketball-only) ·
the app's scrubbable overlay player (no endpoint exposes raw `pose_extractions.landmarks` yet)

## In flight

- **Reference generation (#18)** — ingesting now. Flow clips land in `scripts/reference-inbox/
  <skill>/` with a `.txt` prompt each. Both validation gates dropped from v1 (ADR 0011; #19/#20).
- `extractReferencePoses.ts` (legacy) and `devtools/review`'s live-run path still use the browser
  harness, deliberately not swapped this pass (ADR 0012's "Alternatives"). Claude's own call
  (~13-15s) is now the biggest remaining latency chunk - a quality lever, not touched.
- `npm run rebuild-band --workspace scripts [skill]` re-derives a band without ingesting - live
  `reference_bands` still reflects the OLD formula, rerun to pick up `confidence` + laterality.
- Laterality margins are a discriminated union now (#42, closed) - narrow on `basis` before
  reading `marginRatio`. `0004_storage_access_scoping.sql` isn't idempotent for itself. Found,
  not fixed: `api/test/attempts.test.ts` fails `tsc` (stale mock).

## Blocked / needs a human

- **The band is not trustworthy and attempts are self-graded (#39).** `free-throw-woman-left2` is
  both a seeded reference clip and the attempt used to verify the loop. Plumbing proven, not quality.
- **Phase detection is wrong on `real-clip-free-throw-right2` (#41)** — `setup === dip`, elbow
  read at 158.6° (true ~85°). **Camera angle is computed, stored, ignored (#40)** — settle with
  one Flow clip pair (same prompt, two angles) before gating.
- **Generate more Flow clips** into `scripts/reference-inbox/` — 2 of 6 (`docs/GENERATING-
  REFERENCE-CLIPS.md`; portrait 9:16 only). `rlsIsolation.test.ts` needs `SUPABASE_PUBLISHABLE_KEY`
  in `scripts/.env`; not set. Apple Developer account available, Google OAuth is not (#4, #8).

## Process

Work lands on `main` directly (ADR 0008). CI is disabled — `npm test --workspace pipeline` and
`npm run check-state --workspace scripts` are the only gates.

## Where truth lives

See `CLAUDE.md` § Where truth lives (a second copy here is the duplication CLAUDE.md forbids).

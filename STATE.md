# STATE — read this first

<!-- HARD RULES (enforced by scripts/checkState.ts — run it yourself, CI is off):
     1. This file is REWRITTEN in place, never appended to. Max 60 lines.
     2. It holds only CURRENT state. History goes in SESSION-NOTES.md.
     3. Nothing enters "Works today" without the command that verified it.
     4. Never commit a conflict marker. -->

**Last updated:** 2026-08-08 · Travis (#3: storage RLS was open to anon) + Richard's 08-07 ADR 0012

## Works today

- **The full record→upload→process loop, verified live end-to-end** against the real (shared)
  project: signed-URL upload → `mocapWorker.ts` 144/144 → real Claude call → `complete`, rendered
  in-browser and **on a physical iPhone via Expo Go** (SDK 54). Gallery-pick too. **~23-25s.**
- **Light theme**; history collapsed (`AttemptSummaryRow` → modal); `errorMessageFrom` no leak.
- **`devtools/review` is a stage-by-stage pipeline debugger**: per-stage cards, scrubbable
  overlay (dashes low-confidence joints), feature chart, live SSE upload, plus a **Compare tab**.
- All migrations `0001`–`0008` applied (`0008` by hand via the dashboard SQL editor).
- `pipeline` 136, `coach` 18, `api` 13, `supabase-client` 7, `reference-bands` 7, `workers` 16 -
  all passing, typecheck clean except `api` (see "In flight"). `extractor/`: pytest 9 passing.
- **One extractor for every job (#38 + ADR 0012).** `scripts/pythonExtraction.ts` is the single
  entrypoint; `mocapWorker`, `analyzeAttempt`, `ingestReferences`, `extractReferencePoses` and
  `devtools/review`'s live run all call it. No Chromium, no static server, no WASM anywhere.
  **5-9x faster**: 76s → 10s on a 240-frame clip, 52s → 8.8s on 4K iPhone; detection identical.
  Still-rendering is concurrent (a real race, fixed); `coachWorker` overlaps its re-download.
- `0007` live: the 8 pre-existing reference clips are `source=null`, excluded from the band.
  `npm run fetch-model --workspace scripts` fetches the 9MB pose model for fresh clones.
- **RLS 12/12 on tables AND storage** — `npm test --workspace scripts -- test/rlsIsolation.test.ts`,
  2026-08-08. Until today `0002`'s anon grants were live and OR-ing past `0004`; `0008` dropped
  them. **Ownership is vacuous until auth (#4):** `user_id` is NULL on all 24 attempts, so
  `user_id = auth.uid()` is NULL not true — service-key-only. The suite seeds its own.
- **Tolerance bands use declared width** — `mean ± clamp(K×SD, tolerance, ceiling)`, widths in
  `content/skills.json`. **All six read `'ok'`** since **#41** widened phase detection's smoothing
  window (5 → 9, `keyEvents.ts`). `right2` setup 25 → 16, `elbowAngle` 158.6° → 117.9°, SD → 11.2.

## Not built yet

Auth · real Realtime push (app polls) · horizontal worker scaling · reference generation ·
`bilateral_symmetric`/`stance_handedness` · multi-sport metric/phase system (basketball-only) ·
the app's scrubbable overlay player (no endpoint exposes raw `pose_extractions.landmarks` yet)

## In flight

- **Reference generation (#18)** — ingesting now. Flow clips land in `scripts/reference-inbox/
  <skill>/` with a `.txt` prompt each. Both validation gates dropped from v1 (ADR 0011; #19/#20).
- **#12 is the open half of #38: are the native numbers RIGHT?** Re-measured 2026-08-08, numbers
  on the issue: worst drift 36% / **157%** / 61%, was 51/262/44 before #41. Phase detection is
  only ~40% of it — the floor is real landmark disagreement (median 1.1cm/joint; on flow-left
  `release` is frame 134 in BOTH engines yet metrics read there differ 128/136%). VFR seek drift
  is a second, iPhone-only cause. `browserExtraction.ts`/`extract.html`/`staticServer.ts` are
  callerless but KEPT — the only oracle #12 can grade against.
- **Never replay `0002_storage_policies.sql`** — it recreates the anon grants `0008` removed and
  silently re-opens public read on both buckets. Policies are PERMISSIVE; they OR together.
- **`npm run rebuild-band --workspace scripts [skill]`** re-derives a band without ingesting.
  Live `reference_bands` row predates the band formula AND #41 — rerun to pick up all three.
- **#41 residual:** `right2`'s `dip` reads `kneeBend` 165.9° vs 149.0/134.2 (SESSION-NOTES 08-08).
  Claude's call (~13-15s) is now the biggest latency chunk — a quality lever, untouched.
- Laterality margins are a discriminated union (#42) - narrow on `basis` before reading
  `marginRatio`. Found, not fixed: `api/test/attempts.test.ts` fails `tsc` (stale mock).

## Blocked / needs a human

- **The band is not trustworthy and attempts are self-graded (#39).** `free-throw-woman-left2` is
  both a seeded reference clip and the attempt used to verify the loop. Plumbing proven, not quality.
- **Camera angle is computed, stored, ignored (#40)** — shooter-confounded, settle with one Flow
  clip pair (same prompt, two angles) before gating.
- **Generate more Flow clips** into `scripts/reference-inbox/` — 2 of 6. See
  `docs/GENERATING-REFERENCE-CLIPS.md`; portrait 9:16 only (landscape crops the raised arm).
- Apple Developer account is available, Google OAuth is not — bears on #4 and #8.

## Process

Work lands on `main` directly (ADR 0008). CI is disabled — `npm test --workspace pipeline` and
`npm run check-state --workspace scripts` are the only gates.

## Where truth lives

See `CLAUDE.md` § Where truth lives (a second copy here is the duplication CLAUDE.md forbids).

# STATE — read this first

<!-- HARD RULES (enforced by scripts/checkState.ts — run it yourself, CI is off):
     1. This file is REWRITTEN in place, never appended to. Max 60 lines.
     2. It holds only CURRENT state. History goes in SESSION-NOTES.md.
     3. Nothing enters "Works today" without the command that verified it.
     4. Never commit a conflict marker. -->

**Last updated:** 2026-08-08 · Merged: Travis (#3 storage RLS reassert, #38 unified extractor,
#41 phase-detection fix) + Richard (ADR 0012 Python extraction, ADR 0013 progressive rendering,
ADR 0014 video cleanup/local storage, phone-testing fixes, SDK 57 + EAS dev build for real upload)

## Works today

- **Attempt detail renders progressively (ADR 0013)** - stills/phase blocks show as soon as
  `extraction` lands, spinners cover whichever half hasn't landed, not one blank wait to `'complete'`.
- **Attempt videos no longer live in the cloud forever (ADR 0014)** - `coachWorker.ts` deletes an
  attempt's video from Storage once `'complete'`; recordings persist to device Documents first.
  Verified live. Cost: `devtools/review`'s scrub player loses playback post-completion.
- **One extractor for every job (#38 + ADR 0012)** - `scripts/pythonExtraction.ts` is the single
  entrypoint for all extraction callers. No Chromium, no WASM. **5-9x faster**, ~23-25s end to end.
- **RLS reasserted on tables AND storage (#3 reopened, now closed)** - `0002`'s anon grants were
  OR-ing past `0004`; `0008` drops them, replay-safe. Ownership still vacuous until auth (#4).
- **#41 phase detection fixed** - smoothing window widened 5→9; all six contract metrics now read
  `'ok'` on `right2`. Small residual: `dip` kneeBend still off (165.9° vs 149/134.2°).
- **App back on SDK 57 + an EAS development build** - `expo-file-system`'s native `File.upload()`
  only exists past SDK 54; restored it instead of patching more JS-side workarounds (chase is in
  SESSION-NOTES.md). `eas.json`/`app.config.js` EAS-linked, `expo-doctor` 20/20 - **needs a human**
  to finish (below). **Validity gate judges the shot, not the whole clip. Duplicate
  `attempt_evaluations` rows fixed** (pgmq redelivery; dedupes to latest/clip).
- All migrations `0001`–`0008` applied. Bands use declared width from `content/skills.json`.
  `devtools/review`: stage debugger, scrubbable overlay, feature chart, live upload, Compare tab.
- `pipeline` 138, `coach` 18, `api` 13, `supabase-client` 7, `reference-bands` 7, `workers` 18,
  `app` 16, `scripts` 13 - all passing, typecheck clean except `api` (see "In flight").

## Not built yet

Auth · real Realtime push (app polls) · horizontal worker scaling · reference generation ·
`bilateral_symmetric`/`stance_handedness` · multi-sport metric/phase system (basketball-only) ·
the app's scrubbable overlay player (no endpoint exposes raw `pose_extractions.landmarks` yet)

## In flight

- **Reference generation (#18)** — ingesting now. Flow clips land in `scripts/reference-inbox/
  <skill>/` with a `.txt` prompt each. Both validation gates dropped from v1 (ADR 0011; #19/#20).
- **Never replay `0002_storage_policies.sql`** — recreates the anon grants `0008` removed.
  Policies are PERMISSIVE; they OR together.
- **#12, open half of #38: are the native numbers RIGHT?** Worst drift 36%/157%/61%; ~40% is
  phase detection, rest is real landmark disagreement (median 1.1cm/joint). `browserExtraction.ts`
  is callerless but KEPT as #12's only oracle.
- Claude's own call (~13-15s) is now the biggest remaining latency chunk, deliberately untouched.
  Redelivery-causes-duplicate-rows root cause isn't fixed, only its read-side symptom.
- **`npm run rebuild-band --workspace scripts [skill]`** re-derives a band without ingesting.
  Live `reference_bands` row predates the band formula AND #41's fix — rerun to pick up both.
- Laterality margins are a discriminated union (#42) - narrow on `basis` before reading
  `marginRatio`. Found, not fixed: `api/test/attempts.test.ts` fails `tsc` (stale mock).

## Blocked / needs a human

- **`eas build --profile development --platform ios` must run once, interactively, in your own
  terminal** — iOS credentials (cert + provisioning profile) never existed; EAS can't generate
  them without your Apple ID auth (2FA). Then `npx expo start --dev-client`, not plain `expo start`.
- **The band is not trustworthy and attempts are self-graded (#39).** `free-throw-woman-left2` is
  both a seeded reference clip and the attempt used to verify the loop. Plumbing proven, not quality.
- **Camera angle is computed, stored, ignored (#40)** — shooter-confounded, settle with one Flow
  clip pair (same prompt, two angles) before gating.
- **Generate more Flow clips** into `scripts/reference-inbox/` — 2 of 6. See
  `docs/GENERATING-REFERENCE-CLIPS.md`; portrait 9:16 only (landscape crops the raised arm).
  `rlsIsolation.test.ts` needs `SUPABASE_PUBLISHABLE_KEY` in `scripts/.env`; not set.
- Apple Developer account is available, Google OAuth is not — bears on #4 and #8.

## Process

Work lands on `main` directly (ADR 0008). CI is disabled — `npm test --workspace pipeline` and
`npm run check-state --workspace scripts` are the only gates.

## Where truth lives

See `CLAUDE.md` § Where truth lives (a second copy here is the duplication CLAUDE.md forbids).

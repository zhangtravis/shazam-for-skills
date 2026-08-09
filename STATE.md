# STATE — read this first

<!-- HARD RULES (enforced by scripts/checkState.ts — run it yourself, CI is off):
     1. This file is REWRITTEN in place, never appended to. Max 60 lines.
     2. It holds only CURRENT state. History goes in SESSION-NOTES.md.
     3. Nothing enters "Works today" without the command that verified it.
     4. Never commit a conflict marker. -->

**Last updated:** 2026-08-08 · Richard's session (attempt detail renders progressively instead of
one all-or-nothing wait; attempt videos now delete from Storage after processing + persist locally)

## Works today

- **Attempt detail renders progressively (ADR 0013)** - stills/phase blocks show as soon as
  `extraction` lands (`'analyzing'`), an inline spinner covers whichever half (a phase's
  comparison, coaching text) hasn't landed yet, rather than one blank wait until `'complete'`.
  Zero API changes needed - the data was already there, only the render gate was.
- **Attempt videos no longer live in the cloud forever (ADR 0014)** - `coachWorker.ts`
  best-effort-deletes an attempt's video from Storage once `'complete'`; `localVideoStorage.ts`
  moves a fresh recording into the device's Documents dir first, so the user's own copy is the
  durable one. Verified live (upload→process→confirmed-404). Known cost, not an oversight:
  `devtools/review`'s scrub player loses attempt-video playback post-completion.
- **Video upload from the phone actually works** (RN's Blob polyfill can't build one from raw
  data - `fetch()` a local `file://` URI and take `.blob()` off the Response instead,
  `app/lib/upload.ts`). **Validity gate judges the shot, not the whole clip** now
  (`pipeline/src/validity.ts`, longest contiguous detected run, gap-tolerant) - un-masked #41 as
  a side effect (see "Blocked" below). **Duplicate `attempt_evaluations` rows fixed** (pgmq
  redelivery on a worker dying mid-job; `listAttemptEvaluationsForSkill` dedupes to latest/clip).
- **Upload-to-feedback latency fixed** - Python extraction, not per-frame browser seeking (ADR
  0012, **6.7x faster**, ~23-25s end to end); closes a live references-vs-attempts instrument
  mismatch bug too. **App verified end to end on a physical iPhone** via Expo Go (SDK 54, always
  `cd app` before `expo start`). Light theme, on feedback. Detail: SESSION-NOTES.md.
- **`devtools/review`**: stage-by-stage debugger, scrubbable overlay, feature chart, live SSE
  upload, **Compare tab** (attempt vs reference, phase-locked scrub track).
- All migrations `0001`–`0007` applied via the Supabase CLI. RLS live on all four tables. Bands
  use declared width, not clip extrema (`mean ± clamp(K×SD, tolerance, ceiling)`, `confidence`
  shown in `devtools/review`).
- `pipeline` 137, `coach` 18, `api` 13, `supabase-client` 7, `reference-bands` 7, `workers` 17,
  `app` 16 - all passing, typecheck clean except `api` (see "In flight").

## Not built yet

Auth · real Realtime push (app polls) · horizontal worker scaling · reference generation ·
`bilateral_symmetric`/`stance_handedness` · multi-sport metric/phase system (basketball-only) ·
the app's scrubbable overlay player (no endpoint exposes raw `pose_extractions.landmarks` yet)

## In flight

- **Reference generation (#18)** — ingesting now. Flow clips land in `scripts/reference-inbox/
  <skill>/` with a `.txt` prompt each. Both validation gates dropped from v1 (ADR 0011; #19/#20).
- `extractReferencePoses.ts` (legacy) and `devtools/review`'s live-run path still use the browser
  harness (ADR 0012's "Alternatives"). Claude's own call (~13-15s) is the biggest remaining
  latency chunk - a quality lever, not touched. The redelivery-causes-duplicate-evaluation-rows
  root cause (see above) isn't fixed, only its read-side symptom - worth a real fix if it recurs.
- `npm run rebuild-band --workspace scripts [skill]` re-derives a band without ingesting - live
  `reference_bands` still reflects the OLD formula. `0004_storage_access_scoping.sql` isn't
  idempotent for itself. Found, not fixed: `api/test/attempts.test.ts` fails `tsc` (stale mock).

## Blocked / needs a human

- **The band is not trustworthy and attempts are self-graded (#39).** `free-throw-woman-left2` is
  both a seeded reference clip and the attempt used to verify the loop. Plumbing proven, not quality.
- **Phase detection is wrong on `real-clip-free-throw-right2` (#41), now unmasked and worse than
  known** — `setup === dip`, elbow at 158.6° (true ~85°); confirmed live that ALL 6 contract
  metrics come back out-of-band, not just elbow angle - higher priority now that the validity-gate
  fix above stopped incidentally hiding it. **Camera angle computed, stored, ignored (#40)**.
- **Generate more Flow clips** into `scripts/reference-inbox/` — 2 of 6 (`docs/GENERATING-
  REFERENCE-CLIPS.md`; portrait 9:16 only). `rlsIsolation.test.ts` needs `SUPABASE_PUBLISHABLE_KEY`
  in `scripts/.env`; not set. Apple Developer account available, Google OAuth is not (#4, #8).

## Process

Work lands on `main` directly (ADR 0008). CI is disabled — `npm test --workspace pipeline` and
`npm run check-state --workspace scripts` are the only gates.

## Where truth lives

See `CLAUDE.md` § Where truth lives (a second copy here is the duplication CLAUDE.md forbids).

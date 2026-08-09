# STATE — read this first

<!-- HARD RULES (enforced by scripts/checkState.ts — run it yourself, CI is off):
     1. This file is REWRITTEN in place, never appended to. Max 60 lines.
     2. It holds only CURRENT state. History goes in SESSION-NOTES.md.
     3. Nothing enters "Works today" without the command that verified it.
     4. Never commit a conflict marker. -->

**Last updated:** 2026-08-08 · Richard's session (upload actually works now; a duplicate-rows
crash traced to worker redelivery; validity gate redesigned around the shot, not the whole clip)

## Works today

- **Video upload from the phone actually works** - `expo-file-system`'s `File` object and
  `new Blob([arrayBuffer])` both looked plausible and both silently failed on this RN version
  (0 bytes sent, then a hard throw). What works: `fetch()` a local `file://` URI and take
  `.blob()` off the Response - RN's own native-blob-bridge pattern. `app/lib/upload.ts`.
- **Validity gate judges the shot, not the whole clip** (`pipeline/src/validity.ts`) - finds the
  longest contiguous run of detected frames (gap-tolerant) and checks wrist travel against THAT,
  not overall clip detection rate. Fixes a real false rejection (a long clip with dead time around
  a real shot). Side effect: this un-masks #41 for `free-throw-right2` - now correctly passes
  validity, but all 6 contract metrics come back out-of-band once phase detection mishandles it.
- **Duplicate `attempt_evaluations` rows fixed** - pgmq redelivers if a worker dies mid-processing
  before archiving (confirmed: 7/14 clips had 2 rows each), crashing the app's history list on a
  React key collision. `listAttemptEvaluationsForSkill` now dedupes to the latest row per clip.
- **Upload-to-feedback latency fixed** - `mocapWorker.ts`/`analyzeAttempt.ts` extract via the
  Python extractor now, not a per-frame-seeking browser harness (ADR 0012, **6.7x faster**,
  ~23-25s end to end). Closes a live bug: references/attempts were graded by different instruments.
- **App verified on a physical iPhone via Expo Go, full loop working end to end on-device**
  (SDK 54, down from 57 - the App Store ceiling; always `cd app` before `expo start`, never
  `npm run start --workspace app` from root). Light theme on direct feedback (off the dark "Film
  Room" palette, now stale by design); history collapsed (`AttemptSummaryRow` → modal). Detail on
  all app/upload/validity work above: SESSION-NOTES.md.
- **`devtools/review`**: stage-by-stage debugger, scrubbable overlay, feature chart, live SSE
  upload, **Compare tab** (attempt vs reference, phase-locked scrub track).
- All migrations `0001`–`0007` applied via the Supabase CLI. RLS live on all four tables. Bands
  use declared width, not clip extrema (`mean ± clamp(K×SD, tolerance, ceiling)`, `confidence`
  shown in `devtools/review`).
- `pipeline` 137, `coach` 18, `api` 13, `supabase-client` 7, `reference-bands` 7, `workers` 15 -
  all passing, typecheck clean except `api` (see "In flight"). `extractor/` (Python): 9 passing.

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

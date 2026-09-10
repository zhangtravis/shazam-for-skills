# STATE — read this first

<!-- HARD RULES (enforced by scripts/checkState.ts — run it yourself, CI is off):
     1. This file is REWRITTEN in place, never appended to. Max 60 lines.
     2. It holds only CURRENT state. History goes in SESSION-NOTES.md.
     3. Nothing enters "Works today" without the command that verified it.
     4. Never commit a conflict marker. -->

**Last updated:** 2026-09-09 · Travis (agent): isolated UI redesign on `codex/ui-redesign`,
not merged into main. Demo/setup: [app/README.md](app/README.md). Native capture unverified.

## Works today

- **Redesigned app with front/back camera control:** `npm test --workspace app` → 85 passed;
  `npx tsc --noEmit -p app/tsconfig.json` → clean. Browser-reviewed desktop + 375/320px.
- **Extraction runs on-device via the official MediaPipe iOS SDK**, same Swift code on Mac
  (`mac-reference-harness/`) and iPhone (`app/modules/pose-extractor`); Python deprecated.
- **`golf-iron-swing` resolves purely from JSON, no skill-id branching.** Ingested + banded
  (`ingestReferencesIOS.ts golf-iron-swing` → 5/5); proven end to end via `devtools/review`.
- **The app analyzes each skill as itself.** `/v1/skills/:id/content` serves `definition`
  (`frameSignals`/`phases`/`metrics`/`validity`); `analyzeOnDevice` requires it. Real golf:
  `address=25 top=70 impact=102 finish=143`, where old `undefined` THREW; basketball byte-identical.
- **A full-length attempt survives `submit-extraction`.** 16 MiB `bodyLimit` on that route only,
  others at Fastify's 1 MiB. Clips capped at 20s on BOTH paths (`app/lib/clipDuration.ts`).
- **Reference (COACH) stills are cached BY ingestion** (`scripts/referenceStills.ts`), not a
  separate manual `render-frames` run — golf backfilled, verified 4/4 through the real route.
  Stills size to the real image (`app/lib/stillAspect.ts`): 720x1280 basketball, 1280x720 golf.
- **Read paths never select `landmarks`** (`POSE_EXTRACTION_SUMMARY_COLUMNS`): 2.73 MB on a
  600-frame row, TOASTed, so `select *` timed out the history list. Workers keep the full read.
- **`GET /v1/attempts` is batched: 9 round trips, flat** — was 176 for 21 attempts / ~4s, now 1.3s,
  same 9 for 1 attempt or 30. Guarded by a call-count test, not a timing one.
- **Attempt video never uploads (ADR 0015)** — only 4 on-device JPEGs, to `attempt-stills`.
  **Laterality (#42) fixed** (5% margin, tail trimmed): 6/8 clips confident, 2 abstain — replace.
- **Raw stills survive both workers (ADR 0017).** `coachWorker` deletes nothing and retries the
  download for 30s, since `evaluate_jobs` is queued before the phone uploads. Unit-verified only
  (`npm test --workspace workers` → 19); on a device this is UNVERIFIED.
- Server never trusts client-computed diffs. Also still true: progressive rendering (ADR 0013),
  RLS reasserted (#3), #41 phase detection fixed. Migrations `0001`-`0010` applied.
- All passing: `pipeline` 237, `skill-registry` 32, `reference-bands` 14, `scripts` 43, `coach` 40, `supabase-client` 18, `api` 29, `workers` 19, `app` 85.
  `tsc` clean except `attempts.test.ts:13` (`54e5216`) and `verifyRotationHandling.ts` (`5279ab3`), both pre-existing.

## Not built yet

Auth · real Realtime push (app polls) · horizontal worker scaling · on-device SKELETON drawing ·
Android `pose-extractor` (stub) · tennis content · `stance_handedness` laterality (still throws) ·
remembering the skill choice ACROSS SCREENS (session's picker is its own state).

## In flight

- **#11 steps 6-8 done.** `analyzeAttempt`/`analyzeReferenceClip` take a skill and EVERY call site
  passes one, the app included. Golf vocabulary: `initial_plateau`/`nearest_local_extremum_forward`,
  smoothing `window`, two-phase metrics, `holdFrom`, `bilateral_symmetric`. A new field
  `analyzeAttempt` reads must also go in `AnalysisDefinition` (`api/src/routes/skills.ts`).
- **`finishHold` deferred** from golf's metrics — no ground truth to tune `dropMargin`. A JSON edit.
- **GPU delegate unresolved** — CPU parity proven; GPU crashes in Simulator. CPU stays default.
- **Tennis is next (#22)** — 20 stroke clips in `scripts/harvest-clips/` (gitignored, UNREVIEWED).
- **Nothing cleans up `attempt-stills` (#43)** — ~4 small JPEGs per attempt until a sweep lands.
  `coachWorker`'s pass-2 callout render has never once drawn on a still; the retry should change
  that, unverified on a device.

## Blocked / needs a human

- **The app runs on a real device via EAS**; local builds stay blocked (Expo SDK 57 wants Swift
  tools 6.2, Xcode 16.2 ships 6.0). Native capture still needs device verification; UI is also browser-reviewed.
- **`scripts/harvest-inbox/` clips are UNREVIEWED**; `pga-11s-24s.mp4` collapses `address`/`top`
  onto frame 1. Detector is fine — curated `rory-0s-7s` resolves all four. Review before use.
- **Camera angle computed, stored, ignored (#40)** — a whole-clip yaw average is meaningless for a
  rotating skill, so the mixed-view band warning is ADVISORY ONLY.
- `rlsIsolation.test.ts` needs `SUPABASE_PUBLISHABLE_KEY` in `scripts/.env`; not set.
- Apple Developer account is available, Google OAuth is not — bears on #4 and #8.

## Process

Work lands on `main` directly (ADR 0008). CI is disabled — `npm test --workspace pipeline` and
`npm run check-state --workspace scripts` are the only gates.

## Where truth lives

See `CLAUDE.md` § Where truth lives (a second copy here is the duplication CLAUDE.md forbids).

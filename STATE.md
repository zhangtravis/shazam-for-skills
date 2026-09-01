# STATE — read this first

<!-- HARD RULES (enforced by scripts/checkState.ts — run it yourself, CI is off):
     1. This file is REWRITTEN in place, never appended to. Max 60 lines.
     2. It holds only CURRENT state. History goes in SESSION-NOTES.md.
     3. Nothing enters "Works today" without the command that verified it.
     4. Never commit a conflict marker. -->

**Last updated:** 2026-09-01 · Travis (agent): **the app can submit a golf attempt AS golf.**
`/v1/skills/:id/content` now serves a `definition` (analyzeAttempt's 4th arg) and the record
screen has a skill picker. Earlier same day: "stuck on Uploading" was `api`'s 1 MiB body limit —
`submit-extraction` carries ~5 KB of landmarks per frame, so any clip past ~7s at 30fps 413'd
mid-upload and the app, having no request timeout, hung instead of showing it. See SESSION-NOTES.

## Works today

- **Extraction runs on-device via the official MediaPipe iOS SDK**, same Swift code on Mac
  (`mac-reference-harness/`, ingested all 5 golf clips) and iPhone (`app/modules/pose-extractor`);
  Python deprecated. Xcode 16.2 needs the iOS 18.3 runtime.
- **`golf-iron-swing` resolves purely from JSON, no skill-id branching anywhere.** Ingested +
  banded (`cd scripts && npx tsx ingestReferencesIOS.ts golf-iron-swing` → 5/5). **Proven END TO
  END on real golf video** via `devtools/review` live-run (`rory-0s-7s`): `address=24 top=70
  impact=102 finish=143`, `4/4 stills`, `complete`.
- **The app analyzes each skill as itself.** `/v1/skills/:id/content` serves `definition`
  (`frameSignals`/`phases`/`metrics`/`validity`); `analyzeOnDevice` requires it. Real stored golf
  extraction: `address=25 top=70 impact=102 finish=143`, where the old `undefined` fallback THREW.
  Basketball byte-identical. Picker on the preview stage, remembered (`app/lib/skillPreference.ts`).
- **A full-length attempt survives `submit-extraction`.** 16 MiB `bodyLimit` on that route only,
  every other route at Fastify's 1 MiB (real socket: 20s@60fps = 5.33 MiB → 200; `/v1/attempts` at
  2 MiB → 413). Clips capped at 20s on BOTH paths (`app/lib/clipDuration.ts`; iOS ignores
  `videoMaxDuration` on a library pick).
- **Attempt video never uploads (ADR 0015)** — only 4 on-device JPEGs, to `attempt-stills`.
  **Laterality (#42) fixed** (5% margin, tail trimmed): 6/8 clips confident, 2 abstain — replace.
- Server never trusts client-computed diffs. Also still true: progressive rendering (ADR 0013),
  RLS reasserted (#3), #41 phase detection fixed. Migrations `0001`-`0010` applied.
- `pipeline` 237, `skill-registry` 32, `reference-bands` 14, `scripts` 40, `coach` 40,
  `supabase-client` 7, `api` 28, `workers` 18, `app` 44 — all passing. `tsc` clean except
  `api/test/attempts.test.ts:13` (pre-existing stale mock, `54e5216`).

## Not built yet

Auth · real Realtime push (app polls) · horizontal worker scaling · on-device SKELETON drawing ·
Android `pose-extractor` (stub) · tennis content · `stance_handedness` laterality (still throws;
`bilateral_symmetric` is implemented) · remembering the skill choice ACROSS SCREENS (the session
screen's picker is still its own state, defaulting to basketball unless routed with a `skill` param).

## In flight

- **#11 steps 6-8 done.** `analyzeAttempt`/`analyzeReferenceClip` take a skill and EVERY call site
  now passes one, the app included. Golf vocabulary: `initial_plateau`/
  `nearest_local_extremum_forward`, smoothing `window`, two-phase metrics, `holdFrom`,
  `bilateral_symmetric`. If you add a field `analyzeAttempt` reads, add it to `AnalysisDefinition`
  (`api/src/routes/skills.ts`) too, or app and server disagree about the same clip.
- **`finishHold` deliberately deferred** from golf's metric set — needs hold semantics on an
  up-positive signal with no ground truth to tune `dropMargin`. Machinery exists; it is a JSON edit.
- **GPU delegate unresolved** — CPU parity proven; GPU crashes in Simulator. CPU stays default.
- **Tennis is next (#22).** 20 stroke clips in `scripts/harvest-clips/` (gitignored, UNREVIEWED).

## Blocked / needs a human

- **Ingest gotchas:** run from `scripts/`, not repo root; a clip that uploaded but failed extraction is skipped forever — recovery in SESSION-NOTES.
- **The app runs on a real device via EAS** (an attempt reached `api` from the phone on 2026-09-01);
  local builds stay blocked (Expo SDK 57 wants Swift tools 6.2, Xcode 16.2 ships 6.0; does NOT
  affect `mac-reference-harness`). No agent here can drive a device, so `app/` is unit-verified only.
- **`scripts/harvest-inbox/` clips are UNREVIEWED**; `pga-11s-24s.mp4` collapses `address`/`top`
  onto frame 1. Detector is fine — curated `rory-0s-7s` resolves all four. Review before use.
- **Camera angle computed, stored, ignored (#40)** — `canonical_yaw_degrees` is a whole-clip average,
  meaningless for a rotating skill, so the mixed-view band warning is ADVISORY ONLY. No issue opened.
- `rlsIsolation.test.ts` needs `SUPABASE_PUBLISHABLE_KEY` in `scripts/.env`; not set.
- Apple Developer account is available, Google OAuth is not — bears on #4 and #8.

## Process

Work lands on `main` directly (ADR 0008). CI is disabled — `npm test --workspace pipeline` and
`npm run check-state --workspace scripts` are the only gates.

## Where truth lives

See `CLAUDE.md` § Where truth lives (a second copy here is the duplication CLAUDE.md forbids).

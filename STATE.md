# STATE — read this first

<!-- HARD RULES (enforced by scripts/checkState.ts — run it yourself, CI is off):
     1. This file is REWRITTEN in place, never appended to. Max 60 lines.
     2. It holds only CURRENT state. History goes in SESSION-NOTES.md.
     3. Nothing enters "Works today" without the command that verified it.
     4. Never commit a conflict marker. -->

**Last updated:** 2026-08-30 · Travis (agent): **a golf attempt now runs end to end**, with real
Claude coaching and 4/4 stills, through `devtools/review`. Eight hardcoded basketball sites gone
(the handoff listed five). ADR 0016 item 5 closed. See SESSION-NOTES.md.

## Works today

- **Extraction runs on-device via the official MediaPipe iOS SDK**, same Swift code on Mac
  (`mac-reference-harness/`) and iPhone (`app/modules/pose-extractor`); Python kept, deprecated.
  Mac harness verified end to end — ingested all 5 golf clips (below). Xcode 16.2 needs the iOS
  18.3 runtime (`xcodebuild -downloadPlatform iOS`); `app/` on a device: still unverified.
- **`golf-iron-swing` resolves purely from JSON, no skill-id branching anywhere.** Ingested +
  banded (`cd scripts && npx tsx ingestReferencesIOS.ts golf-iron-swing` → 5/5, band from 5).
  All 9 basketball-hardcoded sites are gone (incl. `devtools/review/public/app.js`); each derives
  phases from the resolved object, sorted by frame index for display.
  **Proven END TO END on real golf video** via `devtools/review` live-run (`rory-0s-7s`):
  `address=24 top=70 impact=102 finish=143`, `Claude: 0 drill(s)`, `4/4 stills`, `complete`.
  Basketball re-run unchanged (`releaseIsRaise passed`, 3 drills, 4/4).
- **Attempt video never uploads (ADR 0015)** — only 4 on-device JPEGs, to `attempt-stills`.
- **Laterality (#42) fixed** (5% margin, tail trimmed). 6/8 clips confident; 2 abstain — replace.
- Server never trusts client-computed diffs. Also still true: progressive rendering (ADR 0013),
  RLS reasserted (#3), #41 phase detection fixed. Migrations `0001`-`0010` applied.
- `pipeline` 237, `skill-registry` 32, `reference-bands` 14, `scripts` 40, `coach` 30,
  `supabase-client` 7, `api` 23, `workers` 18, `app` 19 — all passing. `tsc` clean except
  `api/test/attempts.test.ts:13` (pre-existing stale mock, commit `54e5216`).

## Not built yet

Auth · real Realtime push (app polls) · horizontal worker scaling · on-device SKELETON drawing ·
Android `pose-extractor` (empty stub) · tennis skill content ·
`stance_handedness` laterality (declared, still throws — `bilateral_symmetric` now implemented)

## In flight

- **#11 steps 6-8 done.** `analyzeAttempt`/`analyzeReferenceClip` take a skill; every server-side
  call site passes one (exception: `app/app/index.tsx:239` passes `undefined`, honestly commented).
  New vocabulary added for golf: `initial_plateau`/`nearest_local_extremum_forward` phase
  strategies, declarable smoothing `window`, two-phase metrics, `holdFrom`, `bilateral_symmetric`.
- **`finishHold` deliberately deferred** from golf's metric set — needs hold semantics on an
  up-positive signal with no ground truth to tune `dropMargin`. Machinery exists; it is a JSON edit.
- **Mixed-view band warning is ADVISORY ONLY (#40).** `canonical_yaw_degrees` is a whole-clip
  average, meaningless for a rotating skill — a golf clip reads sagittal at address, coronal averaged.
- Laterality margins are a discriminated union (#42) — narrow on `basis` first; `ondeviceParityCompare.ts` branches on it by ternary, which the compiler cannot check.
- **GPU delegate unresolved** — CPU parity proven; GPU crashes in Simulator. CPU stays default.
- **Tennis is next (#22).** 20 stroke clips in `scripts/harvest-clips/` (gitignored, UNREVIEWED).
- **Never replay `0002_storage_policies.sql`** — recreates the anon grants `0008` removed.

## Blocked / needs a human

- **Ingest gotchas:** run it from `scripts/`, not repo root; a clip that uploaded but failed
  extraction is skipped forever - see SESSION-NOTES for the recovery.
- **`app/` binary still blocked**: Expo SDK 57 needs Swift tools 6.2, Xcode 16.2 ships 6.0 (needs
  macOS Tahoe 26 + Xcode 26; does NOT affect `mac-reference-harness`, plain Swift 5/iOS 15, no
  Expo). `eas build` stalled on Apple ID/2FA; never used a paid EAS account — remote builds untried.
- **Golf is proven via `devtools/review` only, NOT the app or the api/worker queue.** That
  live-run uses the deprecated Python extractor; `app/`'s capture and the `api`→`workers` queue
  stay unit-verified, blocked on the `app/` binary. `PHASE_LABEL` untouched (no `label` in
  `PhaseDecl`), so golf renders raw ids — unpolished, not wrong.
- **`scripts/harvest-inbox/` clips are UNREVIEWED**; `pga-11s-24s.mp4` collapses `address`/`top`
  onto frame 1. Detector is fine — curated `rory-0s-7s` resolves all four. Review before use.
- **Camera angle computed, stored, ignored (#40)** — per-phase classification is the real fix; no GitHub issue opened for it yet.
- `rlsIsolation.test.ts` needs `SUPABASE_PUBLISHABLE_KEY` in `scripts/.env`; not set.
- Apple Developer account is available, Google OAuth is not — bears on #4 and #8.

## Process

Work lands on `main` directly (ADR 0008). CI is disabled — `npm test --workspace pipeline` and
`npm run check-state --workspace scripts` are the only gates.

## Where truth lives

See `CLAUDE.md` § Where truth lives (a second copy here is the duplication CLAUDE.md forbids).

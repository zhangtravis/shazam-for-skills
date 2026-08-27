# STATE — read this first

<!-- HARD RULES (enforced by scripts/checkState.ts — run it yourself, CI is off):
     1. This file is REWRITTEN in place, never appended to. Max 60 lines.
     2. It holds only CURRENT state. History goes in SESSION-NOTES.md.
     3. Nothing enters "Works today" without the command that verified it.
     4. Never commit a conflict marker. -->

**Last updated:** 2026-08-26 · Travis (agent): skill registry #11 steps 6-8 — golf authored and
asserted on real clips, NOT yet ingested. Richard: #39 guard, tennis harvest (#36/#22). See SESSION-NOTES.md.

## Works today

- **Extraction runs on-device via the official MediaPipe iOS SDK, same Swift code on Mac
  (`mac-reference-harness/`) and iPhone (`app/modules/pose-extractor`).** Python kept, deprecated.
  **Mac harness verified end to end here** — it ingested all 5 golf clips (below). Xcode 16.2 needs
  the iOS 18.3 runtime installed (`xcodebuild -downloadPlatform iOS`) or destinations resolve
  flakily. `app/` on a device: still unverified.
- **`golf-iron-swing` resolves purely from JSON, no skill-id branching in `pipeline/`.**
  `npm test --workspace pipeline` → 237 passing (`golfSkill.test.ts` matches ground truth on all 8
  phase frames). **Ingested and banded**: `cd scripts && npx tsx ingestReferencesIOS.ts
  golf-iron-swing` → 5/5, band from 5 (meets the floor), iOS phases within 1-5 frames of the Python
  analysis. **But golf emits NO coaching** — see "Blocked". Verdict + scope: ADR 0016.
- **Attempt video never uploads (ADR 0015)** — only 4 on-device JPEGs, to `attempt-stills`.
- **Laterality (#42) fixed** (5% margin, tail trimmed). 6/8 clips confident; 2 abstain — replace.
- Server never trusts client-computed diffs. Also still true: progressive rendering (ADR 0013),
  RLS reasserted (#3), #41 phase detection fixed. Migrations `0001`-`0010` applied.
- `pipeline` 237, `skill-registry` 18, `reference-bands` 14, `scripts` 36, `coach` 18,
  `supabase-client` 7, `api` 19, `workers` 16, `app` 12 — all passing. `tsc` clean except
  `api/test/attempts.test.ts` (pre-existing stale mock).

## Not built yet

Auth · real Realtime push (app polls) · horizontal worker scaling · on-device SKELETON drawing ·
Android `pose-extractor` (empty stub) · **golf's reference band** · tennis skill content ·
`stance_handedness` laterality (declared, still throws — `bilateral_symmetric` now implemented)

## In flight

- **#11 steps 6-8 done.** `analyzeAttempt`/`analyzeReferenceClip` take a skill; all *server-side*
  call sites pass one. Exception: `app/app/index.tsx:239` passes `undefined` (honestly commented) -
  `SkillContent` (api/src/routes/skills.ts) carries no frameSignals/phases/metrics/validity yet.
  New vocabulary: `initial_plateau` + `nearest_local_extremum_forward`, declarable `window`
  (basketball 9, golf 25), two-phase metrics (`baselinePhase`/`normalizeBy`), `holdFrom` replacing
  a hardcoded `phases.release`, `bilateral_symmetric` + `not_applicable`.
- **`finishHold` deliberately deferred** from golf's metric set — needs hold semantics on an
  up-positive signal with no ground truth to tune `dropMargin`. Machinery exists; it is a JSON edit.
- **Mixed-view band warning is ADVISORY ONLY (#40).** `canonical_yaw_degrees` is a whole-clip
  average, meaningless for a rotating skill — a golf clip reads sagittal at address, coronal averaged.
- Laterality margins are a discriminated union (#42) — narrow on `basis` first.
  `scripts/ondeviceParityCompare.ts` branches on it by ternary, which the compiler cannot check.
- **GPU delegate unresolved** — CPU parity proven; GPU crashes in Simulator. CPU stays default.
- **Tennis is next (#22).** 20 stroke clips in `scripts/harvest-clips/` (gitignored, UNREVIEWED).
- **Never replay `0002_storage_policies.sql`** — recreates the anon grants `0008` removed.

## Blocked / needs a human

- **Golf is ingested but emits NO coaching.** `coach/src/contract.ts`'s `PHASE_ORDER`/
  `METRIC_INFO` are basketball literals (`app/lib/metricInfo.ts` is a hand-synced duplicate), so
  golf's phases match nothing, `groupDiffByPhase` returns `[]`, and the fallback emits empty
  `perPhaseFeedback` with NO error. Widening those is the next task. ADR 0016 scope item 5.
- **Ingest gotchas (both cost time today):** run it from `scripts/`, not the repo root; and a clip
  that uploaded but failed extraction is skipped forever - see SESSION-NOTES for the recovery.
- **`app/` binary still blocked**: Expo SDK 57 needs Swift tools 6.2, Xcode 16.2 ships 6.0 (needs
  macOS Tahoe 26 + Xcode 26; does NOT affect `mac-reference-harness` - plain Swift 5 / iOS 15, no
  Expo). `eas build` stalled on Apple ID/2FA; **never used a paid EAS account** — remote builds untried, not proven blocked.
- **Camera angle computed, stored, ignored (#40)** — per-phase classification is the real fix;
  no GitHub issue opened for it yet.
- `rlsIsolation.test.ts` needs `SUPABASE_PUBLISHABLE_KEY` in `scripts/.env`; not set.
- Apple Developer account is available, Google OAuth is not — bears on #4 and #8.

## Process

Work lands on `main` directly (ADR 0008). CI is disabled — `npm test --workspace pipeline` and
`npm run check-state --workspace scripts` are the only gates.

## Where truth lives

See `CLAUDE.md` § Where truth lives (a second copy here is the duplication CLAUDE.md forbids).

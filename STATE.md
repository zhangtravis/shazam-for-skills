# STATE — read this first

<!-- HARD RULES (enforced by scripts/checkState.ts — run it yourself, CI is off):
     1. This file is REWRITTEN in place, never appended to. Max 60 lines.
     2. It holds only CURRENT state. History goes in SESSION-NOTES.md.
     3. Nothing enters "Works today" without the command that verified it.
     4. Never commit a conflict marker. -->

**Last updated:** 2026-08-14 · Richard: on-device MediaPipe (ADR 0015) is production; laterality
(#42) fixed; attempt video never reaches Supabase now. See SESSION-NOTES.md for the full trail.

## Works today

- **Extraction runs on-device via the official MediaPipe iOS SDK, same Swift code on Mac
  (`mac-reference-harness/`) and iPhone (`app/modules/pose-extractor`).** Python kept, deprecated.
  **Not verified: the actual `app/` binary end-to-end** - see "Blocked" below.
- **The attempt video never uploads (ADR 0015); only 4 on-device-extracted JPEGs do, to a new
  `attempt-stills` bucket (`0010_*.sql`).** Stress-tested with 2 full real clips end to end against
  the real Supabase project (real extraction, real stills, both workers, a real Claude call,
  correct rendered output, cleaned up after). Found and fixed a real bug along the way, in code
  never executed before this session: `extractStills`'s `AVAssetImageGenerator` used default
  tolerance (`.positiveInfinity`), which snapped every requested timestamp to the same nearby
  keyframe - 4 phase stills spanning 3+ seconds came back byte-identical. Fixed with
  `requestedTimeToleranceBefore/After = .zero`, confirmed via `docs/ondevice-parity/
  verify-extract-stills.swift` (plain `swift` script, no Xcode project - immune to the toolchain
  wall below) - distinct hashes, correct poses per phase, re-verified through the full pipeline.
- **Laterality (#42) fixed**: `longestLateralitySegment` trims a hallucinated tail before
  resolution, `CONFIDENCE_MARGIN_RATIO` is 5% (was 1%), and 3 stale real-clip test fixtures were
  regenerated from the current extractor. 6/8 real clips resolve confidently and correctly; the
  other 2 deterministically abstain - traced to thin/occluded source footage, not an algorithm
  gap. Fix: replace those 2 reference clips.
- Server never trusts client-computed diffs (re-derives via `pipeline` in submit-extraction).
  Also still true: progressive rendering (ADR 0013), one Python extractor for legacy callers
  (#38/ADR 0012), RLS reasserted (#3), #41 phase detection fixed. Migrations `0001`-`0010` applied.
- `pipeline` 143, `coach` 18, `supabase-client` 7, `reference-bands` 7, `api` 19, `workers` 16,
  `app` 12 - all passing. `scripts`/Python also pass (RLS suite skipped, pre-existing env gap).
  `tsc` clean except `api/test/attempts.test.ts` (pre-existing stale mock, below).

## Not built yet

Auth · real Realtime push (app polls) · horizontal worker scaling · on-device SKELETON drawing
(stills upload raw, overlay still drawn server-side) · `bilateral_symmetric`/`stance_handedness` ·
multi-sport metric/phase system (basketball-only) · Android `pose-extractor` (empty stub)

## In flight

- Laterality margins are a discriminated union (#42) - narrow on `basis` before reading
  `marginRatio`. `api/test/attempts.test.ts` fails `tsc` (stale mock, pre-existing, not fixed).
  Revisit the 5% margin if a wider clip set narrows the fragile(≤5%)/decisive(13%+) gap.
- **GPU delegate default is unresolved** - CPU parity proven; GPU crashes in Simulator, untested
  on a physical device. CPU stays default.
- **Reference generation (#18)** — ingesting now, via the iOS path. Both validation gates dropped
  from v1 (ADR 0011; #19/#20).
- **Never replay `0002_storage_policies.sql`** — recreates the anon grants `0008` removed.
- Claude's own call (~13-15s) is the biggest remaining latency chunk, deliberately untouched.

## Blocked / needs a human

- **Building the real app is blocked two independent ways, both confirmed, neither fixed.**
  (1) Local Xcode: Expo SDK 57 needs Swift tools 6.2 via SPM, this Mac's Xcode 16.2/macOS 15.1.1
  only has 6.0 - hits for both Simulator and device (needs macOS Tahoe 26 + Xcode 26, a full OS
  upgrade, not attempted). A personal Apple Team CAN sign local builds otherwise (confirmed).
  (2) `eas build` needs interactive Apple ID/2FA that stalled on a stale Keychain password - moot
  anyway, since EAS's remote-build flow needs a paid account regardless. Untested: an actual
  device run; everything short of that was tested for real, including against live Supabase.
- **The band is not trustworthy and attempts are self-graded (#39).**
- **Camera angle is computed, stored, ignored (#40)** — settle with one Flow clip pair first.
- **Generate more Flow clips** — 2 of 6, plus the 2 laterality-fragile ones above need replacing.
  `rlsIsolation.test.ts` needs `SUPABASE_PUBLISHABLE_KEY` in `scripts/.env`; not set.
- Apple Developer account is available, Google OAuth is not — bears on #4 and #8.

## Process

Work lands on `main` directly (ADR 0008). CI is disabled — `npm test --workspace pipeline` and
`npm run check-state --workspace scripts` are the only gates.

## Where truth lives

See `CLAUDE.md` § Where truth lives (a second copy here is the duplication CLAUDE.md forbids).

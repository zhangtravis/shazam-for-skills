# STATE — read this first

<!-- HARD RULES (enforced by scripts/checkState.ts — run it yourself, CI is off):
     1. This file is REWRITTEN in place, never appended to. Max 60 lines.
     2. It holds only CURRENT state. History goes in SESSION-NOTES.md.
     3. Nothing enters "Works today" without the command that verified it.
     4. Never commit a conflict marker. -->

**Last updated:** 2026-08-23 · Richard: #39 self-grading guard, tennis harvest tool (#36/#22),
pose model now committed not hook-staged. Travis (agent): skill registry #11 steps 1-5 shipped.
See SESSION-NOTES.md.

## Works today

- **Extraction runs on-device via the official MediaPipe iOS SDK, same Swift code on Mac
  (`mac-reference-harness/`) and iPhone (`app/modules/pose-extractor`).** Python kept, deprecated.
  **Not verified: the actual `app/` binary end-to-end** - see "Blocked" below.
- **The attempt video never uploads (ADR 0015); only 4 on-device-extracted JPEGs do, to a new
  `attempt-stills` bucket (`0010_*.sql`).** Stress-tested end to end against the real Supabase
  project; found and fixed `extractStills` snapping every timestamp to the same keyframe.
- **Laterality (#42) fixed**: `longestLateralitySegment` trims a hallucinated tail before
  resolution, `CONFIDENCE_MARGIN_RATIO` is 5% (was 1%), fixtures regenerated. 6/8 real clips
  resolve confidently; other 2 abstain (thin/occluded footage) - fix is to replace those 2 clips.
- Server never trusts client-computed diffs (re-derives via `pipeline` in submit-extraction).
  Also still true: progressive rendering (ADR 0013), one Python extractor for legacy callers
  (#38/ADR 0012), RLS reasserted (#3), #41 phase detection fixed. Migrations `0001`-`0010` applied.
- `pipeline` 180, `skill-registry` 10, `coach` 18, `supabase-client` 7, `reference-bands` 7,
  `api` 19, `workers` 16, `app` 12, `scripts` 31 (incl. live-Supabase RLS) - all passing. `tsc`
  clean except `api/test/attempts.test.ts` (pre-existing stale mock, below).

## Not built yet

Auth · real Realtime push (app polls) · horizontal worker scaling · on-device SKELETON drawing
(stills upload raw, overlay still drawn server-side) · Android `pose-extractor` (empty stub) ·
skill content beyond basketball (`bilateral_symmetric`/`stance_handedness`, golf, tennis)

## In flight

- Laterality margins are a discriminated union (#42) - narrow on `basis` before reading
  `marginRatio`. Revisit the 5% margin if a wider clip set narrows the fragile/decisive gap.
- **GPU delegate default is unresolved** - CPU parity proven; GPU crashes in Simulator, untested
  on a physical device. CPU stays default.
- **Reference generation (#18)** — ingesting now, via the iOS path. Both validation gates dropped
  from v1 (ADR 0011; #19/#20).
- **Tennis is next (#22).** Harvest tool landed (#36 stage 1); selector pins H.264 (was AV1).
  21 source videos hand-trimmed into 20 stroke clips in `scripts/harvest-clips/` (gitignored,
  UNREVIEWED, harvested pre-fix - verify codec). No `tennis-serve` entry in content/skills/ yet.
- **Skill registry (#11) steps 1-5 done** (`content/skills.json` deleted). **Live attempts are NOT
  skill-driven**: analyzeAttempt/analyzeReferenceClip take no skill. Steps 6-8: see SESSION-NOTES.
- **Never replay `0002_storage_policies.sql`** — recreates the anon grants `0008` removed.
- Claude's own call (~13-15s) is the biggest remaining latency chunk, deliberately untouched.

## Blocked / needs a human

- **Building the real app is blocked two independent ways, both confirmed, neither fixed.**
  (1) Local Xcode: Expo SDK 57 needs Swift tools 6.2 via SPM, this Mac's Xcode 16.2/macOS 15.1.1
  only has 6.0 - hits both Simulator and device (needs macOS Tahoe 26 + Xcode 26, not attempted).
  A personal Apple Team CAN sign local builds otherwise (confirmed). (2) `eas build` needs
  interactive Apple ID/2FA that stalled on a stale Keychain password. **We have never used a paid
  EAS account** - remote builds are untried, not proven blocked. Untested: an actual device run;
  everything short of that was tested for real, including against live Supabase. **Separately fixed:** the
  real project (id `9b379ace-...`) was owned by personal account `rgu0114`, invisible to Travis's
  `rgu0114s-team` invite - confirmed via `eas project:info` refusing on the mismatch, not assumed.
  Made a fresh project under the team instead (`eas init --account rgu0114s-team`, new id in
  `app.config.js`) - untested against a real `eas build`; doesn't touch (2).
- **#39 self-grading guard added** to `analyzeAttempt.ts`/`seedReferenceClips.ts` (details in
  issue comment); band still has no independent validation gate (ADR 0011).
- **Camera angle is computed, stored, ignored (#40)** — settle with one Flow clip pair first.
- **Generate more Flow clips** — 2 of 6, plus the 2 laterality-fragile ones above need replacing.
  `rlsIsolation.test.ts` needs `SUPABASE_PUBLISHABLE_KEY` in `scripts/.env`; not set.
- Apple Developer account is available, Google OAuth is not — bears on #4 and #8.

## Process

Work lands on `main` directly (ADR 0008). CI is disabled — `npm test --workspace pipeline` and `npm run check-state --workspace scripts` are the only gates.

## Where truth lives

See `CLAUDE.md` § Where truth lives (a second copy here is the duplication CLAUDE.md forbids).

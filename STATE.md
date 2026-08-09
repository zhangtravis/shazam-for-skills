# STATE — read this first

<!-- HARD RULES (enforced by scripts/checkState.ts — run it yourself, CI is off):
     1. This file is REWRITTEN in place, never appended to. Max 60 lines.
     2. It holds only CURRENT state. History goes in SESSION-NOTES.md.
     3. Nothing enters "Works today" without the command that verified it.
     4. Never commit a conflict marker. -->

**Last updated:** 2026-08-09 · Richard: on-device MediaPipe extraction (ADR 0015) is now the
production path for both reference clips (Mac, via Simulator) and attempts (iPhone) - Python
extraction deprecated but kept for Travis. Laterality fix (#42) landed same session, see below.

## Works today

- **Extraction runs on-device via the official MediaPipe iOS SDK, same binary on Mac and iPhone
  (ADR 0015).** `app/modules/pose-extractor` (Expo Native Module, CPU delegate) + `mac-reference-
  harness/` (same Swift source, shared by file path) for reference clips via
  `scripts/ingestReferencesIOS.ts` - verified live (real `pose_extractions` row, rebuilt band).
  **Not verified: the actual `app/` binary end-to-end** - this machine's Xcode 16.2 can't build
  SDK 57's Swift-tools-6.2 requirement. Python extraction kept, deprecated, headers point at ADR
  0015. See ADR 0015 / `ondevice-parity-findings.md` for the full evidence trail.
- **Laterality (#42): `longestLateralitySegment` trims a hallucinated tail before resolution, and
  `CONFIDENCE_MARGIN_RATIO` is 5% (was 1%)** - both were letting thin-margin clips flip sides
  between Python and iOS runs of the SAME clip. Re-ran the 8-clip comparison: 6/8 unchanged, 1/8
  now cleanly abstains both platforms, 1/8 now agrees on side (was flipping) with one honest
  residual - confidence still straddles the line on that one clip. See findings doc's "Update:
  the fix, verified".
- **Attempt flow re-derives server-side, never trusts the client** - app POSTs raw landmarks to
  `/v1/attempts/:id/submit-extraction`, `api/` re-runs `analyzeAttempt` before persisting. Video
  upload (`/submit`) now only feeds `render_stills_jobs`; `mocapWorker.ts` no longer extracts.
- Also still true: progressive attempt rendering (ADR 0013), video cleanup post-`'complete'`
  (ADR 0014), one Python extractor for remaining legacy callers (#38/ADR 0012), RLS reasserted
  (#3), #41 phase detection fixed, App on SDK 57 + EAS dev build. Migrations `0001`-`0009` applied.
- `pipeline` 143, `coach` 18, `supabase-client` 7, `reference-bands` 7, `api` 18, `workers` 16,
  `app` 16 - all passing. `scripts` 13 passing / 12 skipped (`SUPABASE_PUBLISHABLE_KEY` unset,
  pre-existing). `tsc` clean except `api/test/attempts.test.ts` (pre-existing stale mock, below).

## Not built yet

Auth · real Realtime push (app polls) · horizontal worker scaling · on-device overlay rendering
(video upload still needed for stills) · `bilateral_symmetric`/`stance_handedness` · multi-sport
metric/phase system (basketball-only) · Android side of `pose-extractor` (stubbed, throws)

## In flight

- Laterality margins are a discriminated union (#42) - narrow on `basis` before reading
  `marginRatio`. `api/test/attempts.test.ts` fails `tsc` (stale mock, pre-existing, not fixed).
  Revisit the 5% margin again if a wider clip set narrows the fragile(≤5%)/decisive(13%+) gap.
- **GPU delegate default is unresolved** - CPU parity proven; GPU crashes in Simulator (real
  Metal/CVMetalTextureCache limitation), untested on a physical device. CPU stays default.
- **Reference generation (#18)** — ingesting now, via the new iOS path. Flow clips land in
  `scripts/reference-inbox/<skill>/`. Both validation gates dropped from v1 (ADR 0011; #19/#20).
- **Never replay `0002_storage_policies.sql`** — recreates the anon grants `0008` removed.
- Claude's own call (~13-15s) is the biggest remaining latency chunk, deliberately untouched.
- **`npm run rebuild-band --workspace scripts [skill]`** re-derives a band without ingesting.

## Blocked / needs a human

- **`eas build --profile development --platform ios` must run once, interactively, in your own
  terminal** — iOS credentials never existed; EAS can't generate them without your Apple ID (2FA).
  Then `npx expo start --dev-client`. Also the only way to run the new pose-extractor module
  inside the real app - unverified until then.
- **The band is not trustworthy and attempts are self-graded (#39).** `free-throw-woman-left2` is
  both a seeded reference clip and the attempt used to verify the loop. Plumbing proven, not quality.
- **Camera angle is computed, stored, ignored (#40)** — settle with one Flow clip pair first.
- **Generate more Flow clips** into `scripts/reference-inbox/` — 2 of 6. Portrait 9:16 only.
  `rlsIsolation.test.ts` needs `SUPABASE_PUBLISHABLE_KEY` in `scripts/.env`; not set.
- Apple Developer account is available, Google OAuth is not — bears on #4 and #8.

## Process

Work lands on `main` directly (ADR 0008). CI is disabled — `npm test --workspace pipeline` and
`npm run check-state --workspace scripts` are the only gates.

## Where truth lives

See `CLAUDE.md` § Where truth lives (a second copy here is the duplication CLAUDE.md forbids).

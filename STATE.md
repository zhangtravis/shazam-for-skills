# STATE — read this first

<!-- HARD RULES (enforced by scripts/checkState.ts — run it yourself, CI is off):
     1. This file is REWRITTEN in place, never appended to. Max 60 lines.
     2. It holds only CURRENT state. History goes in SESSION-NOTES.md.
     3. Nothing enters "Works today" without the command that verified it.
     4. Never commit a conflict marker. -->

**Last updated:** 2026-09-09 · Travis (agent): merged `codex/ui-redesign` into `main`. The app is
redesigned end to end and still runs the on-device overlay flow. Phone-side rendering of both
overlay passes remains unverified on a device.

## Works today

- **The redesigned app typechecks and passes its own suite.** Shared `StudioHeader` nav, framed
  viewfinder, front/back camera button (disabled while recording and without permission), two-up
  phase grid past `layout.wideBreakpoint`. Verified: `app` 121 passing, `npx tsc --noEmit -p
  app/tsconfig.json` → exit 0. Browser-reviewed to 320px; NOT verified on a device.
- **The overlay geometry is real and shared.** `pipeline/src/overlay.ts`'s pure `buildOverlayPlan`
  drives both rasterizers, so they cannot drift on connection lists or draw order by construction.
  Verified: `pipeline` 244 passing.
- **The Mac rasterizer draws real pixels from that plan** for reference-clip stills, in
  production. Verified: `scripts` 83 passing.
- **The Swift rasterizer typechecks** against the same plan (`swiftc -typecheck`, iOS Simulator
  SDK, exit 0) — has not run; see Blocked.
- **`mocapWorker.ts` and the render round trip are deleted** — the phone draws its own skeleton
  and uploads a finished PNG (ADR 0018), asserted at the screen level in
  `app/test/screens.test.tsx`. Recoverable from `git show f7f4229:workers/src/mocapWorker.ts`.
- **The pending-stills contract is unit-tested behind a mocked filesystem**: `savePendingStills`
  never throws and returns exactly what it moved; callers fall back to the pre-move path for the
  rest. `CalloutRenderer`'s watcher latches its attempt id, so leaving `/session` cannot stop it.
- **Extraction runs on-device via the official MediaPipe iOS SDK**, same Swift code on Mac
  (`mac-reference-harness/`) and iPhone (`app/modules/pose-extractor`); Python deprecated.
- **The app analyzes each skill as itself**; golf and basketball both resolve purely from JSON.
- **A signed upload URL minted with `upsert: true` accepts a bare overwriting PUT** (the app
  sends no `x-upsert`). Proven live: mint, PUT twice at one path, both `200 OK`. Pass 2 won't 409.
- **Every cached reference still is re-rendered in ADR 0018's draw order.** `render-frames --
  basketball-free-throw` → 11 extractions / 44 uploads / exit 0; `-- golf-iron-swing` → 5 / 20 /
  0. `render-frames` and `download-references` now exit 1 on a run that did nothing
  (`scripts/runReport.ts`).
- Server never trusts client-computed diffs. Progressive rendering (ADR 0013), RLS reasserted
  (#3), read paths never select `landmarks` (TOASTed, 2.73 MB/row). Migrations `0001`-`0010`
  applied.
- All passing, re-run after the merge: `pipeline` 244, `app` 121, `scripts` 83, `coach` 40,
  `supabase-client` 20, `api` 31, `workers` 10, `skill-registry` 32, `reference-bands` 14.
  `npm run check-state --workspace scripts` → ok.

## Not built yet

Auth · real Realtime push (app polls) · horizontal worker scaling · Android `pose-extractor`
(stub) · tennis content · `stance_handedness` laterality (still throws) · remembering the skill
choice ACROSS SCREENS.

## In flight

- **Tennis is next (#22)** — 20 stroke clips in `scripts/harvest-clips/` (gitignored, UNREVIEWED).
- **`finishHold` deferred** from golf's metrics — no ground truth to tune `dropMargin`.
- **GPU delegate unresolved** — CPU parity proven; GPU crashes in Simulator. CPU stays default.

## Blocked / needs a human

- **Phone rendering both overlay passes is code-complete but device-unverified.**
  `OverlayRenderer.swift` typechecks but has never drawn a pixel — #44's one open acceptance
  criterion. Same for the redesigned capture UI: browser review is not proof of native capture.
- **The app runs on device via EAS**; local builds stay blocked (Expo SDK 57 wants Swift tools
  6.2, Xcode 16.2 ships 6.0). No agent here can drive a device: `app/` is unit-verified only.
- **`scripts/harvest-inbox/` clips are UNREVIEWED**; review before use.
- **Camera angle computed, stored, ignored (#40)** — ADVISORY ONLY.
- `rlsIsolation.test.ts` needs `SUPABASE_PUBLISHABLE_KEY` in `scripts/.env`; not set.
- Apple Developer account available, Google OAuth is not — bears on #4 and #8.

## Process

Work lands on `main` directly (ADR 0008). CI is disabled — `npm test --workspace pipeline` and
`npm run check-state --workspace scripts` are the only gates.

## Where truth lives

See `CLAUDE.md` § Where truth lives (a second copy here is the duplication CLAUDE.md forbids).

# STATE — read this first

<!-- HARD RULES (enforced by scripts/checkState.ts — run it yourself, CI is off):
     1. This file is REWRITTEN in place, never appended to. Max 60 lines.
     2. It holds only CURRENT state. History goes in SESSION-NOTES.md.
     3. Nothing enters "Works today" without the command that verified it.
     4. Never commit a conflict marker. -->

**Last updated:** 2026-09-09 · Travis (agent): `render-frames`/`download-references` no longer exit
0 after doing nothing (`scripts/runReport.ts`). Earlier: #44's three review defects are fixed and
proven (final-fix-report.md); phone-side rendering is still unverified on device.

## Works today

- **The overlay geometry is real and shared.** `pipeline/src/overlay.ts`'s pure `buildOverlayPlan`
  drives both rasterizers, so they cannot drift on connection lists or draw order by construction.
  Verified: `pipeline` 244 passing.
- **The Mac rasterizer draws real pixels from that plan** for reference-clip stills, in
  production. Verified: `scripts` 83 passing.
- **The Swift rasterizer typechecks** against the same plan (`swiftc -typecheck`, iOS Simulator
  SDK, exit 0) — has not run; see Blocked.
- **`mocapWorker.ts` and the render round trip are deleted** — no worker renders an attempt still
  any more. Recoverable from `git show f7f4229:workers/src/mocapWorker.ts`.
- **The pending-stills persistence contract is unit-tested behind a mocked filesystem**:
  `savePendingStills` never throws, returns exactly what it moved (partial on one phase's
  failure, `null` on total failure); callers fall back to the pre-move path for what it could not
  move. `CalloutRenderer`'s live watcher now latches its attempt id so back-navigation off
  `/session` cannot stop it. Unit-tested only — not run on a device.
- **Extraction runs on-device via the official MediaPipe iOS SDK**, same Swift code on Mac
  (`mac-reference-harness/`) and iPhone (`app/modules/pose-extractor`); Python deprecated.
- **The app analyzes each skill as itself**; golf and basketball both resolve purely from JSON.
- Server never trusts client-computed diffs. Progressive rendering (ADR 0013), RLS reasserted
  (#3), read paths never select `landmarks` (TOASTed, 2.73 MB/row). Migrations `0001`-`0010`
  applied.
- All passing, re-run after this session's fixes: `pipeline` 244, `skill-registry` 32,
  `reference-bands` 14, `scripts` 83, `coach` 40, `supabase-client` 20, `api` 31, `workers` 10,
  `app` 83. `npm run check-state --workspace scripts` → ok. `npx tsc --noEmit -p app/tsconfig.json`
  → clean.

- **A signed upload URL minted with `upsert: true` accepts a bare overwriting PUT** — the app
  sets no `x-upsert` header itself, so this was the open risk that would have made every pass-2
  callout upload 409. Proven against the real project: mint, PUT twice at one path, both `200 OK`.

- **Every cached reference still is re-rendered in the new draw order, and the re-render now proves
  itself.** `npm run render-frames --workspace scripts -- basketball-free-throw` → `Rendered 11
  extraction(s), skipped 0.`, 44 uploads, exit 0; `-- golf-iron-swing` → 5 / 20 / exit 0; cached stills
  do not self-correct after ADR 0018's draw-order change. `render-frames` and `download-references` now
  tally completed vs skipped and exit 1 when nothing was done and something was skipped, a partial run
  still 0 on purpose (`scripts/runReport.ts`, 10 tests; 11 clips aside → exit 1, 10 of 11 → exit 0).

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
  `OverlayRenderer.swift` typechecks but has never drawn a pixel — issue #44's one open acceptance
  criterion. The coaching-window/navigation behaviour is unit-verified only.
- **The app runs on device via EAS**; local builds stay blocked (Expo SDK 57 wants Swift tools
  6.2, Xcode 16.2 ships 6.0). No agent here can drive a device: `app/` is unit-verified only.
- **`scripts/harvest-inbox/` clips are UNREVIEWED**; review before use.
- **Camera angle computed, stored, ignored (#40)** — ADVISORY ONLY.
- Apple Developer account available, Google OAuth is not — bears on #4 and #8.

## Process

Work lands on `main` directly (ADR 0008). CI is disabled — `npm test --workspace pipeline` and
`npm run check-state --workspace scripts` are the only gates.

## Where truth lives

See `CLAUDE.md` § Where truth lives (a second copy here is the duplication CLAUDE.md forbids).

# STATE — read this first

<!-- HARD RULES (enforced by scripts/checkState.ts — run it yourself, CI is off):
     1. This file is REWRITTEN in place, never appended to. Max 60 lines.
     2. It holds only CURRENT state. History goes in SESSION-NOTES.md.
     3. Nothing enters "Works today" without the command that verified it.
     4. Never commit a conflict marker. -->

**Last updated:** 2026-09-09 · Travis (agent): whole-branch review of on-device overlay
rendering (#44) found three cross-task defects (final-fix-report.md has the detail); all three
are fixed and proven. Phone-side rendering moved out of "Works today" below — unverified on device.

## Works today

- **The overlay geometry is real and shared.** `pipeline/src/overlay.ts`'s pure `buildOverlayPlan`
  drives both rasterizers, so they cannot drift on connection lists or draw order by construction.
  Verified: `pipeline` 244 passing.
- **The Mac rasterizer draws real pixels from that plan** for reference-clip stills, in
  production. Verified: `scripts` 73 passing.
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
  `reference-bands` 14, `scripts` 73, `coach` 40, `supabase-client` 20, `api` 31, `workers` 10,
  `app` 83. `npm run check-state --workspace scripts` → ok. `npx tsc --noEmit -p app/tsconfig.json`
  → clean.

- **A signed upload URL minted with `upsert: true` accepts a bare overwriting PUT** — the app
  sets no `x-upsert` header itself, so this was the open risk that would have made every pass-2
  callout upload 409. Proven against the real project: mint, PUT twice at one path, both `200 OK`.

- **Every cached reference still is re-rendered in the new draw order.**
  `npm run render-frames --workspace scripts -- basketball-free-throw` → 44 stills (11 clips x 4
  phases); `-- golf-iron-swing` → 20 (5 x 4); 0 skips. Needed because the old renderer interleaved
  passes and cached stills do not self-correct (ADR 0018) - without it a device parity check
  compares new-order against old-order and shows a difference that is not a defect.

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
- `rlsIsolation.test.ts` needs `SUPABASE_PUBLISHABLE_KEY` in `scripts/.env`; not set.
- Apple Developer account available, Google OAuth is not — bears on #4 and #8.

## Process

Work lands on `main` directly (ADR 0008). CI is disabled — `npm test --workspace pipeline` and
`npm run check-state --workspace scripts` are the only gates.

## Where truth lives

See `CLAUDE.md` § Where truth lives (a second copy here is the duplication CLAUDE.md forbids).

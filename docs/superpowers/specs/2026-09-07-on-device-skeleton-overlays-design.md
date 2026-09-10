# Design — On-device skeleton overlays (issue #44)

**Date:** 2026-09-07
**Issue:** #44 — Draw skeleton overlays on device, and stop round-tripping attempt stills through the server
**Supersedes:** ADR 0017 (no worker deletes raw attempt stills)
**Closes as moot:** #43 (`attempt-stills` cleanup sweep)

## Problem

[ADR 0015](../../decisions/0015-on-device-ios-extraction.md) moved pose extraction onto the phone,
but rendering stayed on the server because `scripts/renderAnnotatedFrame.ts` draws with
`node-canvas`, a desktop-only library. Nothing in `app/` can turn landmarks into pixels.

That single missing capability is the only reason the following round trip exists:

1. The phone extracts landmarks and grabs the four phase stills (`extractPhaseStills`).
2. It uploads those stills to `attempt-stills` — frames it already had in hand.
3. `mocapWorker` downloads them back, draws the base skeleton, uploads PNGs to `rendered-frames`.
4. `coachWorker` downloads the same raw stills again, draws the flaw callout, re-uploads.
5. The phone downloads the finished PNGs to display.

Everything built around that round trip — the `attempt-stills` bucket, the `render_stills_jobs`
queue, `POST /v1/attempts/:id/submit`, `mocapWorker`, and ADR 0017's two-readers-one-bucket
standoff — is scaffolding erected around step 3. Remove the reason and the scaffolding has no
remaining purpose.

## Decisions taken

Three questions were settled before design. Each changes the shape of the work.

### D1 — Device-rendered stills upload to `rendered-frames`

The phone draws the overlay, displays the local file immediately, and uploads the **finished PNG**
straight to `rendered-frames/<skill>/<extractionId>/<phase>.png`.

Rejected: keeping stills local-only. It deletes more code, but attempt history could then only show
stills on the device that recorded them — every other device, and every attempt older than a cache
eviction, would render "Not detected".

Consequences of D1:

- One writer, zero server-side readers. ADR 0017's race has nothing left to race over.
- `GET /v1/attempts` and `GET /v1/attempts/:id` need **no change at all** — they already sign
  `rendered-frames` by `pose_extraction_id`.
- The bucket split existed only because raw stills upload *before* a `pose_extractions` row exists.
  On-device rendering happens *after* `submit-extraction` returns the `extractionId`, so the second
  bucket has no reason to exist.

### D2 — Swift CoreGraphics rasterizer over a shared TypeScript draw plan

All geometry moves into a new pure module in `pipeline/`. Swift receives a finished list of shapes
and draws them. It owns no knowledge of MediaPipe, skills, phases, or joints.

Rejected: `@shopify/react-native-skia` (a heavy new native dependency, and still a second full
drawing implementation to keep in visual step by hand); and porting the geometry into Swift
directly (two copies of `POSE_CONNECTIONS` and the visibility threshold — precisely the drift the
issue warns about, and a new skill's priority joint would then need editing in two languages).

This directly addresses the issue's stated visual-parity risk: geometry **cannot** drift, because
there is only one copy of it.

### D3 — The phone re-renders and re-uploads for the flaw callout, and the inputs are persisted

When the poll returns `complete` with `coachOutput`, the phone re-renders with the callout and
overwrites the same `rendered-frames` paths. `coachWorker`'s pass-2 render and its
`downloadRawStills` retry loop are both deleted.

Rejected: drawing the callout as a positioned view instead of baking it (elegant, and perfect
parity by construction, but the app would need the joint's coordinates and `GET /v1/attempts`
deliberately never reads `landmarks` — 2.73 MB, TOASTed — so it needs a migration to store callout
coordinates).

**The naive form of this has a real gap, and it is closed rather than accepted.** Pass 2 needs two
ephemeral things to survive the ~15–20s coaching window (ADR 0012 puts the Claude call at 13–15s):
the four raw JPEGs, which `PoseExtractor.extractStills` writes into the iOS temp directory, and the
key-frame landmarks plus `side`, which exist only in memory. Three things break that:

1. **The user navigates away from `session.tsx`.** `useAttemptPolling`'s effect cleanup sets
   `cancelled = true` and clears its timeout on unmount, so a hook hanging off the poll result is
   bound to that screen being mounted, not to the app being alive. Tapping back to record another
   attempt is an ordinary thing to do inside a 15-second window. **This is the most likely failure,
   and it needs no persistence to fix — only a longer-lived owner.**
2. **The app is terminated** (swiped away, or reclaimed under memory pressure). In-memory state is
   gone; the JPEGs may still be on disk but nothing knows their paths.
3. **The app is backgrounded and returned to later.** Usually survivable — iOS suspends JS timers
   rather than killing them — but fails if the temp directory was purged or the app reclaimed.

The fix is two parts, and together they close all three:

- **Hoist the pass-2 owner into `app/app/_layout.tsx`**, so it outlives any single screen. Kills (1)
  outright, at nearly no cost.
- **Persist pass 2's inputs to `Paths.document`**, and resolve any leftovers on next launch. Kills
  (2) and (3), turning a permanent loss into a deferred render.

Cost, stated plainly: roughly **0.5–0.8 MB per in-flight attempt** (4 JPEGs at quality 0.9, plus
~20 KB of landmark JSON), held only until pass 2 succeeds. It does introduce a cleanup lifecycle —
the same *shape* as #43, the issue this work makes moot. The difference is structural, not
cosmetic: on-device there is exactly one owner of those files and no second reader, so it cannot
reproduce ADR 0017's race. It is a lifecycle, not a standoff.

**Why the gap could not simply be repaired later.** Re-rendering on a subsequent launch without
persistence is impossible: `GET /v1/attempts` deliberately never selects `landmarks` (2.73 MB per
row, TOASTed — it is what timed out the history list), so the app cannot fetch back the coordinates
it needs. The video is still on the phone via `persistRecordingLocally`, but recovering one circle
would cost minutes of MediaPipe re-inference. Persisting ~0.8 MB is the cheap side of that trade.

## Architecture

```
pipeline/src/overlay.ts          ← ALL geometry. Pure. No I/O.
      │  buildOverlayPlan(landmarks, side, priorityJoint) → OverlayPlan
      │
      ├─────────────────────────────┬──────────────────────────────
      ▼                             ▼
scripts/renderAnnotatedFrame.ts   app/lib/overlayRender.ts
  node-canvas rasterizer            → JSON → Swift OverlayRenderer
  (reference clips, on a Mac)         CoreGraphics rasterizer
                                      (attempts, on the phone)
```

Both rasterizers iterate the same pre-ordered array of shapes. Neither decides *what* to draw.

### Unit 1 — `pipeline/src/overlay.ts` (new)

Pure coordinate math, no filesystem, no network, no Node-only imports — it satisfies the
`pipeline/` purity rule and is why this module belongs there rather than in `scripts/`.

```ts
export const OVERLAY_STYLE = {
  telestrator: '#FFD447',
  telestratorDim: 'rgba(255, 212, 71, 0.5)',
  chalk: '#F2F4F6',
  chalkDim: 'rgba(242, 244, 246, 0.5)',
  flag: '#FF6B4A',
  lineWidth: 3,
  dash: [4, 3],
  jointRadius: 4,
  calloutRadius: 28,
  confidentVisibility: 0.5,
} as const;

export const POSE_CONNECTIONS: ReadonlyArray<readonly [number, number]>;

/** Keyed by `string`, not coach's `Joint`: `coach` depends on `pipeline`,
 *  so the dependency cannot point back. Call sites keep the `Joint` type. */
export const JOINT_TO_LANDMARKS: Readonly<Record<string, readonly [number, number]>>;

export interface OverlayPlan {
  strokes: Array<{ from: [number, number]; to: [number, number]; color: string; width: number; dash: number[] }>;
  dots: Array<{ at: [number, number]; radius: number; color: string }>;
  circles: Array<{ at: [number, number]; radius: number; color: string; width: number }>;
}

export function buildOverlayPlan(
  imageLandmarks: Array<[number, number, number, number]>,
  side: Side,
  priorityJoint: string | null,
): OverlayPlan;
```

**Coordinate contract.** Point coordinates are **normalized 0–1**; each renderer multiplies by its
own image dimensions, exactly as `renderAnnotatedFrame` does today. Stroke widths and radii are
**absolute pixels**, so both renderers apply the identical `lineWidth: 3`, `jointRadius: 4`,
`calloutRadius: 28`.

Absolute pixels make the two outputs match *at the same resolution*, and in the normal flow they
are: reference stills are 720x1280 for basketball and 1280x720 for golf (`app/lib/stillAspect.ts`),
and the app records at `videoQuality="720p"`, so a recorded attempt lands on the same size as its
skill's reference. A clip picked from the photo library can be any resolution, and there a 3px
stroke reads relatively thinner or thicker once both are scaled into the same comparison card.
Naming it rather than solving it: scaling stroke width by image height would fix the picked-clip
case and *break* the matching recorded case, so the constants stay absolute and this is the
narrower of the two mismatches.

**Ordering contract.** Arrays are emitted pre-ordered — dim strokes, confident strokes, dim dots,
confident dots, then the callout circle. A renderer iterates in order and needs no ordering logic of
its own, so even draw order cannot drift. This preserves today's behaviour, where the low-confidence
pass draws first so the confident skeleton overdraws it.

The visibility rule carries over unchanged and with its reasoning intact: a landmark below
`confidentVisibility` (0.5) draws **dashed and dimmed, never dropped**. An edge is confident only
when both endpoints are.

### Unit 2 — `app/modules/pose-extractor/ios/OverlayRenderer.swift` (new)

```swift
AsyncFunction("renderOverlay") { (imagePath: String, planJson: String, outPath: String) -> String
```

Loads the JPEG, creates a `UIGraphicsImageRenderer` at the image's native pixel size, draws the
plan with `CGContext` (`setLineDash`, `addArc`, `strokePath`, `fillPath`), writes a PNG, returns its
path. Colors arrive as the CSS strings the plan carries and are parsed by a small helper covering
the two forms in use (`#RRGGBB` and `rgba(r, g, b, a)`).

It knows nothing about pose, skills, or phases. That is the whole point of D2.

### Unit 3 — `scripts/renderAnnotatedFrame.ts` (reshaped, not deleted)

Reference-clip stills stay server-rendered forever (rendered once at ingestion on a Mac and cached),
so this file survives. Its geometry moves out to `buildOverlayPlan`; what remains is ffmpeg frame
extraction plus plan iteration into node-canvas.

The `preExtracted` / `perPhase` source kinds lose their only callers (`mocapWorker`, `coachWorker`)
and are deleted with them. `fromVideo` remains.

### Unit 4 — app rendering, persistence, and upload

- **`app/lib/overlayRender.ts` (new).** Given per-phase landmarks, `side`, and an optional
  per-phase priority joint, builds each plan and calls `renderOverlay`. Returns local PNG paths
  keyed by phase. The one place the app turns landmarks into images; both passes go through it.
- **`app/lib/pendingStills.ts` (new).** Pass 2's inputs on disk, following the pattern
  `persistRecordingLocally` already establishes — move the files out of the OS temp directory,
  which is purgeable, into `Paths.document`, which both platforms document as not cleared
  automatically.

  ```
  Paths.document/pending-stills/<attemptId>/
      <phase>.jpg          ← moved out of PoseExtractor's temp dir, not copied
      inputs.json          ← { skill, extractionId, side, landmarksByPhase }
  ```

  API: `savePendingStills(attemptId, inputs)`, `readPendingStills(attemptId)` (null when absent),
  `clearPendingStills(attemptId)`, and `listPendingAttemptIds()`. `move`, not `copy`, for the same
  reason `localVideoStorage.ts` gives — no reason to briefly hold two copies, and nothing needs the
  temp path again.

- **`app/lib/renderCallout.ts` (new).** `renderCallout(attemptId, coachOutput)` — reads the
  persisted inputs, renders pass 2, uploads, then clears the directory. **One implementation, two
  callers** (live and resume below), so the two paths cannot drift.
- **`app/components/CalloutRenderer.tsx` (new).** A component rendering `null`, mounted in
  `_layout.tsx` so it outlives every screen. It owns both triggers:
  - **Live:** watches the just-submitted attempt and calls `renderCallout` when it reaches
    `complete` with `coachOutput`. Deliberately outside `useAttemptPolling`, which stays a pure read.
  - **Resume (once, on mount):** for each id from `listPendingAttemptIds()`, fetch
    `GET /v1/attempts/:id` and act on the status — `complete` with coaching renders and clears;
    `invalid`/`error` clears without rendering; anything still processing is left for the live
    watcher; anything unresolvable and older than 24h is swept. This is the whole of the
    orphan-cleanup story, and it runs where exactly one process can own it.
- **`index.tsx` (pass 1).** After `submit-extraction` returns: `savePendingStills`, render locally,
  upload the PNGs. The stills-upload leg stays but now carries finished PNGs instead of raw JPEGs;
  `submitAttempt` is dropped.
- **`session.tsx`.** Unchanged except for what it no longer does — it holds no rendering
  responsibility at all, which is the point of the hoist.

`app/lib/upload.ts` survives unchanged — the issue listed it for deletion under the local-only
option D1 rejected. Its doc comment is updated to say it now carries rendered PNGs.

### Unit 5 — API

- `POST /v1/attempts/:id/submit-extraction` mints upload URLs into `rendered-frames`, keyed by the
  `extractionId` it just created, instead of `attempt-stills` keyed by `clipId`.
- **New** `POST /v1/attempts/:id/still-upload-urls` mints a fresh set for pass 2. Supabase signed
  upload tokens are single-use, so pass 2 cannot reuse pass 1's URLs.
- `SupabaseStore.createSignedUploadUrl` gains an `upsert` option. Pass 2 overwrites an object that
  already exists; without `upsert` that PUT fails.
- **Deleted:** `POST /v1/attempts/:id/submit`, `mintStillUploadUrls`'s `attempt-stills` form, and
  the `RENDER_STILLS_JOBS_QUEUE` constant.

`GET /v1/attempts` and `GET /v1/attempts/:id` are untouched.

### Unit 6 — Deletions

| Thing | Where | Why it can go |
|---|---|---|
| `mocapWorker.ts` + test + npm script | `workers/` | Its only job was step 3 of the round trip |
| `downloadRawStills` + pass-2 render | `workers/src/coachWorker.ts` | The phone draws the callout now |
| `ATTEMPT_STILLS_BUCKET`, `attemptStillPath` | `supabase-client/src/paths.ts` | No reader, no writer |
| `attempt-stills` bucket + RLS policy + `can_read_attempt_still_path` | migration `0011` | Bucket has no contents and no clients |
| `render_stills_jobs` queue | migration `0011` | No producer, no consumer |
| `preExtracted` / `perPhase` source kinds | `scripts/` | No callers left |

`mocapWorker.ts` is deleted outright rather than emptied. The ADR records the commit it can be
recovered from, so `git show <commit>:workers/src/mocapWorker.ts` brings it back.

After these deletions `coachWorker` is: load extraction, diff, call the coach, persist the
evaluation, mark `complete`. It touches Storage not at all.

### Unit 7 — Migration `0011_drop_attempt_stills_and_render_queue.sql`

Drops the `attempt-stills` SELECT policy, the `can_read_attempt_still_path` function, the bucket
itself and its objects, and the `render_stills_jobs` queue (`pgmq.drop_queue`). Migrations `0009`
and `0010`, which created these, are **not** edited — the repo rule is that an applied migration is
never touched.

### Unit 8 — ADR 0018

Records the on-device rendering decision, supersedes ADR 0017, and names the recovery commit for
`mocapWorker.ts`. It also records why pass 2's inputs are persisted on device — the reasoning in D3
is the part a future reader is most likely to want and least likely to reconstruct, since the
storage cost is visible in the code and the failure it prevents is not.

## Data flow after the change

```
record → analyzeOnDevice (landmarks)     ── all on device, no network yet
       → extractPhaseStills (4 JPEGs)
       → POST /submit-extraction         → extractionId + 4 upload URLs
       → savePendingStills               → Paths.document/pending-stills/<id>/
       → buildOverlayPlan × 4
       → renderOverlay × 4  (Swift)      → 4 local PNGs, displayed IMMEDIATELY
       → PUT × 4 → rendered-frames

       … coachWorker runs: diff, coach, persist, mark complete …

CalloutRenderer (in _layout, outlives every screen)
       → renderCallout(attemptId, coachOutput)
           → readPendingStills
           → POST /still-upload-urls     → 4 fresh URLs
           → buildOverlayPlan × 4 (with priorityJoint)
           → renderOverlay × 4  (Swift)  → 4 local PNGs, displayed IMMEDIATELY
           → PUT × 4 → rendered-frames   (upsert)
           → clearPendingStills

… app killed before that? Next launch, same component:
       → listPendingAttemptIds → GET /v1/attempts/:id → same renderCallout
```

ADR 0013's progressive behaviour is preserved and in fact improves: the base skeleton now appears
with **no network round trip at all**, straight from a local file, rather than after an upload,
a queue hop, a worker render, and a download.

## Error handling

Rendering and uploading stills is **never fatal to an attempt**, matching today's behaviour. A
failed phase degrades to `AttemptComparisonCard`'s existing "Not detected" fallback.

- A phase whose key frame was not detected is skipped before a plan is built, as now.
- A `renderOverlay` failure for one phase is logged and skipped; the other phases proceed
  (`Promise.allSettled`, matching `renderKeyFrameStills`).
- An upload failure is logged and skipped; the local PNG is still displayed for this session.
- A pass-2 failure leaves the pass-1 PNG in place — a still with a skeleton but no callout, which
  is a correct image either way — and, crucially, **does not clear the persisted inputs**, so the
  next launch retries it. `clearPendingStills` runs only after a successful upload.
- A `savePendingStills` failure never throws, matching `persistRecordingLocally`'s own contract -
  but pass 1 renders from what `savePendingStills` actually persisted (falling back to the
  in-memory pre-move path for anything it could not move), never from a blind re-read of disk. A
  total save failure that silently fell back to reading nothing back would have rendered zero
  stills for pass 1 too, not just cost pass 2's retry guarantee.
- `processing_status` remains `coachWorker`'s alone. Nothing in the rendering path touches it.

## Testing

`npm test --workspace pipeline` and `npm run check-state --workspace scripts` are the standing
gates. New coverage:

| Suite | Asserts |
|---|---|
| `pipeline/test/overlay.test.ts` | Plan geometry against the **real-clip fixture** `real-clip-free-throw-right.json`, per the repo's real-over-synthetic rule: the far (left) elbow averages 0.16 visibility on that clip and must land in the DIMMED set, never be dropped — the exact bug the current renderer's comment documents. Also: an edge with one unconfident endpoint is dim; emitted order is dim-before-confident; `priorityJoint: null` emits no circle; `side` selects the correct one of the two landmark indices. |
| `app/lib/overlayRender.test.ts` | The native module is mocked (same pattern as `onDeviceExtraction.test.ts`); asserts the plan handed across the bridge, that a phase with no detected frame is skipped, and that one phase failing does not take the others down. |
| `app/lib/pendingStills.test.ts` | Save/read round trip against a temp `Paths.document`; reading an unknown attempt id returns null rather than throwing; `clearPendingStills` removes the directory; a failed save does not throw. |
| `app/lib/renderCallout.test.ts` | Clears the persisted inputs **only** after a successful upload — the retry guarantee — and leaves them in place when the render or the upload throws. |
| `app/components/CalloutRenderer.test.ts` | Resume dispatch by status: `complete` + coaching renders and clears; `invalid`/`error` clears without rendering; still-processing is left alone; unresolvable and older than 24h is swept. Live and resume paths both route through the one `renderCallout`. |
| `app/lib/overlayRendererSource.test.ts` | Extends the `podspecResources.test.ts` precedent: asserts `OverlayRenderer.swift` is matched by the podspec's `s.source_files`. This is the failure mode that compiles clean and only breaks on a real device. |
| `api/test/attempts.test.ts` | `submit-extraction` returns `rendered-frames` URLs keyed by `extractionId`; `POST /submit` is gone; the new `still-upload-urls` route mints one URL per resolved phase. |
| `workers/test/coachWorker.test.ts` | Never touches Storage; still marks `complete`. The two ADR 0017 tests (never deletes, late still picked up) are deleted with the behaviour they guarded. |
| `workers/test/mocapWorker.test.ts` | Deleted. |

Swift is gated by `swiftc -typecheck` against the iOS simulator SDK, added as a documented command
rather than an automated test (CI is disabled; `xcrun` is a Mac-only dependency).

## What this design does NOT verify

**The Swift ships unverified on a device.** There is no device available in this environment and
`STATE.md` records local iOS builds as blocked (Expo SDK 57 wants Swift tools 6.2, Xcode 16.2 ships
6.0). `swiftc -typecheck` proves `OverlayRenderer.swift` compiles; it proves nothing about what it
draws.

The issue's acceptance criterion — *"Attempt and reference stills look like they came from the same
renderer, checked on a device"* — therefore stays **open** and must be closed by a human with an EAS
build. `STATE.md` will say so in those words rather than claiming the feature works.

## Acceptance mapping

| Issue acceptance criterion | Status after this work |
|---|---|
| Attempt shows skeleton stills with nothing uploaded to `attempt-stills` | Met — the bucket does not exist |
| Flaw callout still appears once coaching completes | Met — survives navigation (hoisted to `_layout.tsx`) and app restart (persisted inputs, resumed on next launch) |
| Attempt and reference stills look like one renderer, checked on a device | **Open** — needs a human device run |
| `mocapWorker`, `render_stills_jobs`, `POST /submit`, `attempt-stills` gone; #43 moot | Met |
| An ADR records the decision, superseding 0017 | Met — ADR 0018 |

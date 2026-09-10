# On-device skeleton overlays — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Draw attempt skeleton overlays on the phone instead of the server, then delete the entire upload-download-render-download round trip that only existed because `app/` could not draw.

**Architecture:** All overlay geometry moves into one pure module in `pipeline/` that emits a renderer-agnostic draw plan. Two rasterizers consume it: node-canvas in `scripts/` (reference clips, on a Mac) and CoreGraphics in Swift (attempts, on the phone). The phone then uploads finished PNGs straight to `rendered-frames`, so `attempt-stills`, `render_stills_jobs`, `POST /submit`, and `mocapWorker` all lose their reason to exist.

**Tech Stack:** TypeScript (Node workspaces), Vitest, Expo Native Modules (Swift/CoreGraphics), Supabase Storage + pgmq, Fastify.

**Spec:** `docs/superpowers/specs/2026-09-07-on-device-skeleton-overlays-design.md`

## Global Constraints

- **`pipeline/` stays pure.** No filesystem, no network, no Node-only imports. `pipeline` has zero runtime dependencies and must keep them.
- **`coach` depends on `pipeline`, never the reverse.** `pipeline/src/overlay.ts` keys joints by `string`, not `coach`'s `Joint` type.
- **All storage paths go through `supabase-client/src/paths.ts`.** Never an inline template string.
- **Schema changes are migrations**, numbered, in `supabase/migrations/`. Never edit an applied migration — `0009` and `0010` are not touched.
- **Never claim something works without the command that proves it.** `STATE.md`'s "Works today" requires the command and its observed output.
- **Standing gates before any push:** `npm test --workspace pipeline` and `npm run check-state --workspace scripts`. CI is disabled; nothing runs these for you.
- **Work lands on `main` directly** (ADR 0008). The final commit message must contain `Closes #44`.
- **Travis runs git himself.** Commit steps below say exactly what to stage and what message to use; stage the files and propose the message rather than running `git commit` unattended.
- **Coordinate contract, verbatim:** plan point coordinates are normalized 0–1; stroke widths and radii are absolute pixels (`lineWidth: 3`, `jointRadius: 4`, `calloutRadius: 28`, `confidentVisibility: 0.5`).
- **Draw-order contract, verbatim:** dim strokes, confident strokes, dim dots, confident dots, then the callout circle. A renderer iterates in order and adds no ordering logic of its own.

### One intentional visual change, recorded here so it is not mistaken for a bug

Today `renderAnnotatedFrame.ts` interleaves passes: dim strokes → dim dots → confident strokes → confident dots, so a confident stroke can overdraw a dim joint dot. The plan's ordering contract puts **all** strokes before **all** dots, so joint dots now always sit on top.

This is deliberate. It applies identically to both rasterizers, so reference and attempt stills stay identical *to each other* — which is the parity that matters. Task 2 asserts the new order explicitly.

---

### Task 1: The shared draw plan

**Files:**
- Create: `pipeline/src/overlay.ts`
- Modify: `pipeline/src/index.ts`
- Test: `pipeline/test/overlay.test.ts`

**Interfaces:**
- Consumes: `Landmark`, `Side` from `pipeline/src/types.ts`; the joint index constants from `pipeline/src/landmarks.ts`.
- Produces: `OVERLAY_STYLE`, `POSE_CONNECTIONS`, `JOINT_TO_LANDMARKS`, `OverlayPlan`, `OverlayStroke`, `OverlayDot`, `OverlayCircle`, and `buildOverlayPlan(imageLandmarks: Landmark[], side: Side, priorityJoint: string | null): OverlayPlan`. Every later task consumes these names.

- [ ] **Step 1: Write the failing test**

Create `pipeline/test/overlay.test.ts`:

```ts
import { describe, expect, it } from 'vitest';
import realClipRight from './fixtures/real-clip-free-throw-right.json';
import { buildOverlayPlan, OVERLAY_STYLE, POSE_CONNECTIONS } from '../src/overlay';
import { LEFT_ELBOW, RIGHT_ELBOW } from '../src/landmarks';
import type { FrameLandmarks, Landmark } from '../src/types';

// The fixture is a bare array, not a { results: [...] } envelope - same cast
// pipeline/test/fixtures.ts:106 already uses for this exact file.
const FRAMES = realClipRight as unknown as FrameLandmarks[];

/** A real detected frame from the free-throw-right clip. The far (left) arm
 * on this clip averages 0.16 visibility and never once clears 0.5 - the
 * exact case renderAnnotatedFrame.ts's own comment documents, and the
 * reason this test uses a real clip rather than a synthetic pose. */
function firstDetectedImageFrame(): Landmark[] {
  const frame = FRAMES.find((f) => f.detected && f.image);
  if (!frame?.image) throw new Error('fixture has no detected image frame');
  return frame.image;
}

describe('buildOverlayPlan', () => {
  it('dims a low-confidence joint instead of dropping it - the far arm must still be drawn', () => {
    const landmarks = firstDetectedImageFrame();
    expect(landmarks[LEFT_ELBOW][3]).toBeLessThan(OVERLAY_STYLE.confidentVisibility);

    const plan = buildOverlayPlan(landmarks, 'right', null);

    const dimDots = plan.dots.filter((d) => d.color === OVERLAY_STYLE.chalkDim);
    const allDots = plan.dots.length;
    expect(allDots).toBe(landmarks.length);
    expect(dimDots.length).toBeGreaterThan(0);
    expect(plan.strokes.length).toBe(POSE_CONNECTIONS.length);
  });

  it('treats an edge as unconfident when either endpoint is', () => {
    const landmarks: Landmark[] = Array.from({ length: 33 }, () => [0.5, 0.5, 0, 1]);
    landmarks[POSE_CONNECTIONS[0][1]] = [0.5, 0.5, 0, 0.1];

    const plan = buildOverlayPlan(landmarks, 'right', null);
    const edge = plan.strokes.find(
      (s) => s.dash.length > 0 && s.color === OVERLAY_STYLE.telestratorDim,
    );
    expect(edge).toBeDefined();
  });

  it('emits dim shapes before confident ones, and all strokes before all dots', () => {
    const landmarks: Landmark[] = Array.from({ length: 33 }, () => [0.5, 0.5, 0, 1]);
    landmarks[0] = [0.1, 0.1, 0, 0.1];

    const plan = buildOverlayPlan(landmarks, 'right', null);
    const firstConfidentStroke = plan.strokes.findIndex((s) => s.dash.length === 0);
    const lastDimStroke = plan.strokes.map((s) => s.dash.length > 0).lastIndexOf(true);
    expect(lastDimStroke).toBeLessThan(firstConfidentStroke);

    const firstConfidentDot = plan.dots.findIndex((d) => d.color === OVERLAY_STYLE.chalk);
    const lastDimDot = plan.dots.map((d) => d.color === OVERLAY_STYLE.chalkDim).lastIndexOf(true);
    expect(lastDimDot).toBeLessThan(firstConfidentDot);
  });

  it('emits no circle without a priority joint', () => {
    const plan = buildOverlayPlan(firstDetectedImageFrame(), 'right', null);
    expect(plan.circles).toEqual([]);
  });

  it('circles the side-appropriate landmark for the priority joint', () => {
    const landmarks: Landmark[] = Array.from({ length: 33 }, () => [0, 0, 0, 1]);
    landmarks[LEFT_ELBOW] = [0.2, 0.3, 0, 1];
    landmarks[RIGHT_ELBOW] = [0.7, 0.8, 0, 1];

    expect(buildOverlayPlan(landmarks, 'right', 'elbow').circles[0]).toEqual({
      at: [0.7, 0.8],
      radius: OVERLAY_STYLE.calloutRadius,
      color: OVERLAY_STYLE.flag,
      width: OVERLAY_STYLE.lineWidth,
    });
    expect(buildOverlayPlan(landmarks, 'left', 'elbow').circles[0].at).toEqual([0.2, 0.3]);
  });

  it('throws on a joint it cannot place, rather than silently drawing nothing', () => {
    const landmarks: Landmark[] = Array.from({ length: 33 }, () => [0, 0, 0, 1]);
    expect(() => buildOverlayPlan(landmarks, 'right', 'eyebrow')).toThrow(/eyebrow/);
  });

  it('keeps every coordinate normalized - a rasterizer scales by its own image size', () => {
    const plan = buildOverlayPlan(firstDetectedImageFrame(), 'right', 'elbow');
    for (const stroke of plan.strokes) {
      for (const [x, y] of [stroke.from, stroke.to]) {
        expect(x).toBeGreaterThanOrEqual(-1);
        expect(x).toBeLessThanOrEqual(2);
        expect(y).toBeGreaterThanOrEqual(-1);
        expect(y).toBeLessThanOrEqual(2);
      }
    }
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm test --workspace pipeline -- overlay`
Expected: FAIL — `Failed to resolve import "../src/overlay"`.

- [ ] **Step 3: Write the implementation**

Create `pipeline/src/overlay.ts`:

```ts
// The single source of truth for what a skeleton overlay looks like.
//
// This module decides WHAT to draw and emits a renderer-agnostic plan; it
// never draws anything itself, which is what lets it live in pipeline/ (pure
// coordinate math, no filesystem, no canvas, no Node-only imports) and be
// consumed by two rasterizers that share no code:
//
//   scripts/renderAnnotatedFrame.ts   node-canvas, on a Mac, reference clips
//   app/modules/pose-extractor/ios/OverlayRenderer.swift
//                                     CoreGraphics, on the phone, attempts
//
// Those two images sit side by side in AttemptComparisonCard. Keeping the
// geometry here is what makes them incapable of drifting - a rasterizer that
// invented its own connection list, visibility rule or draw order would
// reintroduce exactly the divergence this split exists to prevent (issue #44).
import {
  LEFT_ELBOW, RIGHT_ELBOW, LEFT_KNEE, RIGHT_KNEE, LEFT_WRIST, RIGHT_WRIST,
  LEFT_ANKLE, RIGHT_ANKLE, LEFT_SHOULDER, RIGHT_SHOULDER, LEFT_HIP, RIGHT_HIP,
} from './landmarks';
import type { Landmark, Side } from './types';

/** Point coordinates in a plan are NORMALIZED (0-1) - each rasterizer
 * multiplies by its own image's dimensions. Widths and radii are ABSOLUTE
 * PIXELS, so both rasterizers stroke the same thickness at the same
 * resolution. See the spec's coordinate contract for why absolute wins over
 * height-relative here. */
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
  // MediaPipe `visibility` scores "unoccluded in the image", not "did the
  // model track this joint". On a side-view clip the far arm sits below this
  // bar for the whole clip (measured: left elbow averages 0.16 on
  // free-throw-right, never once clears 0.5) while the model still emits
  // stable, anatomically plausible coordinates for it. Below the bar means
  // DIMMED AND DASHED, never dropped - dropping is the "whole far arm
  // vanishes" bug (SESSION-NOTES 2026-08-03/04).
  confidentVisibility: 0.5,
} as const;

export const POSE_CONNECTIONS: ReadonlyArray<readonly [number, number]> = [
  [0, 1], [1, 2], [2, 3], [3, 7], [0, 4], [4, 5], [5, 6], [6, 8], [9, 10],
  [11, 12], [11, 13], [13, 15], [15, 17], [15, 19], [15, 21], [17, 19],
  [12, 14], [14, 16], [16, 18], [16, 20], [16, 22], [18, 20],
  [11, 23], [12, 24], [23, 24],
  [23, 25], [25, 27], [27, 29], [29, 31], [27, 31],
  [24, 26], [26, 28], [28, 30], [30, 32], [28, 32],
];

/** The full six-joint set `coach`'s `Joint` type declares, not just the four
 * basketball's own metrics touch - a future skill's priority joint (hip
 * rotation in a golf swing, say) must already be placeable here.
 *
 * Keyed by `string`, NOT by coach's `Joint`: `coach` depends on `pipeline`,
 * so importing that type here would invert the dependency. Call sites keep
 * the narrow type; this module validates at runtime instead. */
export const JOINT_TO_LANDMARKS: Readonly<Record<string, readonly [number, number]>> = {
  elbow: [LEFT_ELBOW, RIGHT_ELBOW],
  knee: [LEFT_KNEE, RIGHT_KNEE],
  wrist: [LEFT_WRIST, RIGHT_WRIST],
  ankle: [LEFT_ANKLE, RIGHT_ANKLE],
  shoulder: [LEFT_SHOULDER, RIGHT_SHOULDER],
  hip: [LEFT_HIP, RIGHT_HIP],
};

export interface OverlayStroke {
  from: [number, number];
  to: [number, number];
  color: string;
  width: number;
  /** Empty for a solid line. A rasterizer must reset its dash state from
   * this on every stroke rather than carrying the previous one forward. */
  dash: number[];
}

export interface OverlayDot {
  at: [number, number];
  radius: number;
  color: string;
}

export interface OverlayCircle {
  at: [number, number];
  radius: number;
  color: string;
  width: number;
}

/** Draw order is the array order, and across arrays it is strokes, then
 * dots, then circles. A rasterizer iterates and draws; it makes no ordering
 * decisions of its own, so draw order cannot drift between the two of them. */
export interface OverlayPlan {
  strokes: OverlayStroke[];
  dots: OverlayDot[];
  circles: OverlayCircle[];
}

export function buildOverlayPlan(
  imageLandmarks: Landmark[],
  side: Side,
  priorityJoint: string | null,
): OverlayPlan {
  const confident = imageLandmarks.map(([, , , visibility]) => visibility >= OVERLAY_STYLE.confidentVisibility);

  const strokes: OverlayStroke[] = [];
  const dots: OverlayDot[] = [];

  // Low-confidence pass first so the confident skeleton draws OVER it
  // wherever the two overlap, rather than being dimmed by it.
  for (const confidentPass of [false, true]) {
    for (const [a, b] of POSE_CONNECTIONS) {
      // An edge is only confident when BOTH endpoints are - one uncertain
      // endpoint makes the whole segment uncertain.
      if ((confident[a] && confident[b]) !== confidentPass) continue;
      strokes.push({
        from: [imageLandmarks[a][0], imageLandmarks[a][1]],
        to: [imageLandmarks[b][0], imageLandmarks[b][1]],
        color: confidentPass ? OVERLAY_STYLE.telestrator : OVERLAY_STYLE.telestratorDim,
        width: OVERLAY_STYLE.lineWidth,
        dash: confidentPass ? [] : [...OVERLAY_STYLE.dash],
      });
    }
  }
  for (const confidentPass of [false, true]) {
    imageLandmarks.forEach(([x, y], i) => {
      if (confident[i] !== confidentPass) return;
      dots.push({
        at: [x, y],
        radius: OVERLAY_STYLE.jointRadius,
        color: confidentPass ? OVERLAY_STYLE.chalk : OVERLAY_STYLE.chalkDim,
      });
    });
  }

  const circles: OverlayCircle[] = [];
  if (priorityJoint) {
    const pair = JOINT_TO_LANDMARKS[priorityJoint];
    // Loud, not silent: a joint this module cannot place would otherwise
    // produce a still with no callout, indistinguishable from a phase the
    // coach chose not to flag.
    if (!pair) {
      throw new Error(
        `buildOverlayPlan: no landmark mapping for priority joint "${priorityJoint}" - add it to JOINT_TO_LANDMARKS`,
      );
    }
    const idx = side === 'right' ? pair[1] : pair[0];
    circles.push({
      at: [imageLandmarks[idx][0], imageLandmarks[idx][1]],
      radius: OVERLAY_STYLE.calloutRadius,
      color: OVERLAY_STYLE.flag,
      width: OVERLAY_STYLE.lineWidth,
    });
  }

  return { strokes, dots, circles };
}
```

- [ ] **Step 4: Export it from the barrel**

In `pipeline/src/index.ts`, add after the `export * from './renderable';` line:

```ts
export * from './overlay';
```

- [ ] **Step 5: Run the tests**

Run: `npm test --workspace pipeline`
Expected: PASS — the 7 new overlay tests plus the existing 237.

- [ ] **Step 6: Commit**

Stage `pipeline/src/overlay.ts`, `pipeline/src/index.ts`, `pipeline/test/overlay.test.ts`.
Message: `feat(pipeline): add renderer-agnostic overlay draw plan`

---

### Task 2: Point the node-canvas rasterizer at the shared plan

**Files:**
- Modify: `scripts/renderAnnotatedFrame.ts`
- Test: `scripts/test/renderAnnotatedFrame.test.ts` (create)

**Interfaces:**
- Consumes: `buildOverlayPlan`, `OverlayPlan` from Task 1.
- Produces: no signature change. `renderAnnotatedFrame` keeps its exported name and `RenderAnnotatedFrameInput` shape minus the removed source kind.

This task proves the plan drives a real renderer before any Swift exists. If the plan is wrong, it is cheapest to find out here.

- [ ] **Step 1: Write the failing test**

Create `scripts/test/renderAnnotatedFrame.test.ts`:

```ts
import { describe, expect, it, vi } from 'vitest';

const ctx = {
  drawImage: vi.fn(),
  beginPath: vi.fn(),
  moveTo: vi.fn(),
  lineTo: vi.fn(),
  stroke: vi.fn(),
  arc: vi.fn(),
  fill: vi.fn(),
  setLineDash: vi.fn(),
  strokeStyle: '',
  fillStyle: '',
  lineWidth: 0,
};

vi.mock('canvas', () => ({
  loadImage: vi.fn(async () => ({ width: 100, height: 200 })),
  createCanvas: vi.fn(() => ({ getContext: () => ctx, toBuffer: () => Buffer.from('png') })),
}));
vi.mock('node:fs', () => ({ default: { writeFileSync: vi.fn(), rmSync: vi.fn() } }));

import { renderAnnotatedFrame } from '../renderAnnotatedFrame';
import type { Landmark } from 'pipeline';

describe('renderAnnotatedFrame', () => {
  it('scales the plan\'s normalized coordinates by the real image size', async () => {
    const landmarks: Landmark[] = Array.from({ length: 33 }, () => [0.5, 0.25, 0, 1]);

    await renderAnnotatedFrame({
      source: { kind: 'fromVideo', videoPath: '/clip.mp4', timestampSeconds: 1 },
      imageLandmarks: landmarks,
      side: 'right',
      priorityJoint: null,
      outPath: '/out.png',
    });

    // 0.5 * 100 = 50, 0.25 * 200 = 50 - not the raw 0.5/0.25.
    expect(ctx.moveTo).toHaveBeenCalledWith(50, 50);
    expect(ctx.arc).toHaveBeenCalledWith(50, 50, 4, 0, 2 * Math.PI);
  });
});
```

The `node:child_process` mock is REQUIRED, not optional: `extractStillFrame` calls `execFile` through
`promisify` on the `fromVideo` path this test exercises, so without it the test shells out to real ffmpeg.
Add it to the mock block above:

```ts
vi.mock('node:child_process', () => ({ execFile: vi.fn((_cmd, _args, cb) => cb(null, '', '')) }));
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm test --workspace scripts -- renderAnnotatedFrame`
Expected: FAIL — the current implementation still computes its own points, so the assertion on `arc`'s radius argument (`4`, from `OVERLAY_STYLE.jointRadius`) may pass by coincidence while `setLineDash` ordering does not. Confirm the failure message before proceeding.

- [ ] **Step 3: Replace the geometry with plan iteration**

In `scripts/renderAnnotatedFrame.ts`:

Delete the local `POSE_CONNECTIONS`, `TELESTRATOR`, `CHALK`, `FLAG`, `CONFIDENT_VISIBILITY`, `TELESTRATOR_DIM`, `CHALK_DIM`, and `JOINT_TO_LANDMARKS` declarations, and the `Joint` import from `coach`. Replace the `pipeline` import with:

```ts
import { buildOverlayPlan, type Side } from 'pipeline';
```

**Do NOT touch `StillSource`.** Both its arms stay for now: `workers/src/mocapWorker.ts:110`,
`workers/src/coachWorker.ts:207`, `scripts/test/renderKeyFrameStills.test.ts:47` and
`workers/test/mocapWorker.test.ts` all still construct `perPhase`/`preExtracted`, and none of them is
removed until Task 11. Deleting the arm here breaks the `workers` typecheck for nine tasks — and this
task's own gate does not run `workers`, so it would pass while `main` was broken. Task 11 deletes both
arms in the same commit that removes their last callers.

Change `priorityJoint` on `RenderAnnotatedFrameInput` from `Joint | null` to `string | null` —
`buildOverlayPlan` validates it now, and this file no longer needs a `coach` dependency. `Joint` is a
union of string literals, so every existing caller still typechecks against the widened parameter.

Replace the whole drawing block (from `const points = ...` through the closing brace of the `if (priorityJoint)` block) with:

```ts
  const plan = buildOverlayPlan(imageLandmarks, side, priorityJoint);
  const px = (point: [number, number]): [number, number] => [point[0] * image.width, point[1] * image.height];

  // Iterate the plan exactly as written - the ORDER is part of the contract
  // (pipeline/src/overlay.ts), shared with the Swift rasterizer. Adding a
  // sort, a filter or a second pass here is how the two renderers drift.
  for (const stroke of plan.strokes) {
    ctx.setLineDash(stroke.dash);
    ctx.strokeStyle = stroke.color;
    ctx.lineWidth = stroke.width;
    const [fx, fy] = px(stroke.from);
    const [tx, ty] = px(stroke.to);
    ctx.beginPath();
    ctx.moveTo(fx, fy);
    ctx.lineTo(tx, ty);
    ctx.stroke();
  }
  ctx.setLineDash([]);
  for (const dot of plan.dots) {
    ctx.fillStyle = dot.color;
    const [x, y] = px(dot.at);
    ctx.beginPath();
    ctx.arc(x, y, dot.radius, 0, 2 * Math.PI);
    ctx.fill();
  }
  for (const circle of plan.circles) {
    ctx.strokeStyle = circle.color;
    ctx.lineWidth = circle.width;
    const [x, y] = px(circle.at);
    ctx.beginPath();
    ctx.arc(x, y, circle.radius, 0, 2 * Math.PI);
    ctx.stroke();
  }
```

Leave the temp-file handling exactly as it is, including both `if (source.kind === 'fromVideo')` guards
and the random-UUID filename with its comment — that comment explains a real reproduced ENOENT and the
`preExtracted` arm it guards against is still reachable until Task 11.

- [ ] **Step 4: Widen the priority-joint type in renderKeyFrameStills**

In `scripts/renderKeyFrameStills.ts`, change `priorityJointFor`'s return type from `Joint | null` to
`string | null` and drop the now-unused `coach` import. Change nothing else in this file — its `source`
union is Task 11's to shrink.

- [ ] **Step 5: Run the tests**

Run: `npm test --workspace scripts && npm test --workspace pipeline && npm test --workspace workers`
Expected: all PASS, unchanged counts. `workers` is in the list deliberately: it is the suite that would
catch this task accidentally breaking a `renderKeyFrameStills` caller, and this task's own workspace
tests cannot see that.

- [ ] **Step 6: Commit**

Stage `scripts/renderAnnotatedFrame.ts`, `scripts/renderKeyFrameStills.ts`, `scripts/test/`.
Message: `refactor(scripts): draw from the shared overlay plan`

---

### Task 3: The Swift rasterizer

**Files:**
- Create: `app/modules/pose-extractor/ios/OverlayRenderer.swift`
- Modify: `app/modules/pose-extractor/ios/PoseExtractorModule.swift`
- Modify: `app/modules/pose-extractor/src/PoseExtractorModule.ts`
- Test: `app/lib/overlayRendererSource.test.ts`

**Interfaces:**
- Consumes: the JSON encoding of `OverlayPlan` from Task 1.
- Produces: `PoseExtractor.renderOverlay(imagePath: string, planJson: string, outPath: string): Promise<string>` — resolves to the written PNG's path.

- [ ] **Step 1: Write the failing test**

Create `app/lib/overlayRendererSource.test.ts`:

```ts
import { globSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

// Same failure mode podspecResources.test.ts guards, one file over: a Swift
// file that no s.source_files pattern matches compiles nothing, CocoaPods
// warns about nothing, and the app fails at runtime with an unimplemented
// native method. Cheap to assert here, invisible until a device otherwise.
const PODSPEC = path.join(__dirname, '..', 'modules', 'pose-extractor', 'ios', 'PoseExtractor.podspec');
const IOS_DIR = path.dirname(PODSPEC);

describe('OverlayRenderer.swift', () => {
  it('exists where the module expects it', () => {
    expect(globSync('OverlayRenderer.swift', { cwd: IOS_DIR })).toEqual(['OverlayRenderer.swift']);
  });

  it('is matched by a podspec source_files pattern, so it actually compiles', () => {
    const source = readFileSync(PODSPEC, 'utf8');
    const line = source.split('\n').find((l) => l.trim().startsWith('s.source_files '));
    if (!line) throw new Error('s.source_files not found in the podspec');
    const patterns = [...line.matchAll(/['"]([^'"]+)['"]/g)].map((m) => m[1]);
    const matched = patterns.some((p) => globSync(p, { cwd: IOS_DIR }).includes('OverlayRenderer.swift'));
    expect(matched, `no s.source_files pattern matches OverlayRenderer.swift`).toBe(true);
  });

  it('registers renderOverlay on the module', () => {
    const module = readFileSync(path.join(IOS_DIR, 'PoseExtractorModule.swift'), 'utf8');
    expect(module).toContain('AsyncFunction("renderOverlay")');
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm test --workspace app -- overlayRendererSource`
Expected: FAIL — `expected [] to deeply equal [ 'OverlayRenderer.swift' ]`.

- [ ] **Step 3: Write the Swift rasterizer**

Create `app/modules/pose-extractor/ios/OverlayRenderer.swift`:

```swift
import CoreGraphics
import Foundation
import UIKit

/// The phone's half of issue #44: a DUMB rasterizer.
///
/// It knows nothing about pose, MediaPipe, skills, phases or joints - it
/// receives a finished list of shapes from `pipeline`'s `buildOverlayPlan`
/// (pipeline/src/overlay.ts) and draws them. That asymmetry is the whole
/// design: all geometry lives once, in TypeScript, shared with the
/// node-canvas rasterizer in scripts/renderAnnotatedFrame.ts that draws the
/// reference stills these attempt stills sit beside on screen. A connection
/// table or a visibility threshold copied into this file would be the exact
/// drift that split exists to prevent.
///
/// Coordinates arrive NORMALIZED (0-1) and are scaled by the real image
/// size here; widths and radii arrive in ABSOLUTE PIXELS and are used as-is.
struct OverlayPlan: Decodable {
  struct Stroke: Decodable {
    let from: [Double]
    let to: [Double]
    let color: String
    let width: Double
    let dash: [Double]
  }
  struct Dot: Decodable {
    let at: [Double]
    let radius: Double
    let color: String
  }
  struct Circle: Decodable {
    let at: [Double]
    let radius: Double
    let color: String
    let width: Double
  }

  let strokes: [Stroke]
  let dots: [Dot]
  let circles: [Circle]
}

enum OverlayRenderer {
  /// Draws `planJson` onto the image at `imageURL` and writes a PNG to
  /// `outURL`. Returns the written path.
  static func render(imageURL: URL, planJson: String, outURL: URL) throws -> String {
    guard let planData = planJson.data(using: .utf8) else {
      throw NSError(domain: "OverlayRenderer", code: 1, userInfo: [NSLocalizedDescriptionKey: "plan JSON was not valid UTF-8"])
    }
    let plan = try JSONDecoder().decode(OverlayPlan.self, from: planData)

    guard let image = UIImage(contentsOfFile: imageURL.path) else {
      throw NSError(domain: "OverlayRenderer", code: 2, userInfo: [NSLocalizedDescriptionKey: "could not read image at \(imageURL.path)"])
    }

    // scale = 1 and an explicit pixel size, NOT UIImage.size (which is in
    // points): the plan's absolute stroke widths are pixel widths, matching
    // what node-canvas strokes on the reference still. Rendering at the
    // device's own scale factor would silently draw 2x or 3x thicker lines
    // than the reference on any Retina device - a parity break that would
    // only ever be visible on a phone.
    let pixelSize = CGSize(width: image.size.width * image.scale, height: image.size.height * image.scale)
    let format = UIGraphicsImageRendererFormat.default()
    format.scale = 1
    format.opaque = true

    let renderer = UIGraphicsImageRenderer(size: pixelSize, format: format)
    let png = renderer.pngData { context in
      image.draw(in: CGRect(origin: .zero, size: pixelSize))
      let cg = context.cgContext
      cg.setLineCap(.butt)

      // Iterate exactly as the plan is ordered - strokes, then dots, then
      // circles. The order is part of the contract shared with the
      // node-canvas rasterizer; sorting or regrouping here breaks it.
      for stroke in plan.strokes {
        cg.setLineDash(phase: 0, lengths: stroke.dash.map { CGFloat($0) })
        cg.setStrokeColor(OverlayRenderer.color(stroke.color).cgColor)
        cg.setLineWidth(CGFloat(stroke.width))
        cg.beginPath()
        cg.move(to: OverlayRenderer.point(stroke.from, in: pixelSize))
        cg.addLine(to: OverlayRenderer.point(stroke.to, in: pixelSize))
        cg.strokePath()
      }
      cg.setLineDash(phase: 0, lengths: [])

      for dot in plan.dots {
        cg.setFillColor(OverlayRenderer.color(dot.color).cgColor)
        cg.beginPath()
        cg.addArc(center: OverlayRenderer.point(dot.at, in: pixelSize), radius: CGFloat(dot.radius), startAngle: 0, endAngle: 2 * .pi, clockwise: false)
        cg.fillPath()
      }

      for circle in plan.circles {
        cg.setStrokeColor(OverlayRenderer.color(circle.color).cgColor)
        cg.setLineWidth(CGFloat(circle.width))
        cg.beginPath()
        cg.addArc(center: OverlayRenderer.point(circle.at, in: pixelSize), radius: CGFloat(circle.radius), startAngle: 0, endAngle: 2 * .pi, clockwise: false)
        cg.strokePath()
      }
    }

    try png.write(to: outURL)
    return outURL.absoluteString
  }

  private static func point(_ normalized: [Double], in size: CGSize) -> CGPoint {
    let x = normalized.count > 0 ? normalized[0] : 0
    let y = normalized.count > 1 ? normalized[1] : 0
    return CGPoint(x: CGFloat(x) * size.width, y: CGFloat(y) * size.height)
  }

  /// Parses the two CSS forms `OVERLAY_STYLE` actually uses - `#RRGGBB` and
  /// `rgba(r, g, b, a)`. Deliberately not a general CSS colour parser:
  /// pipeline/src/overlay.ts is the only producer, and a form it does not
  /// emit should fail visibly (magenta) rather than be silently approximated.
  private static func color(_ css: String) -> UIColor {
    let trimmed = css.trimmingCharacters(in: .whitespaces)
    if trimmed.hasPrefix("#"), trimmed.count == 7 {
      let hex = String(trimmed.dropFirst())
      var value: UInt64 = 0
      guard Scanner(string: hex).scanHexInt64(&value) else { return .magenta }
      return UIColor(
        red: CGFloat((value >> 16) & 0xFF) / 255.0,
        green: CGFloat((value >> 8) & 0xFF) / 255.0,
        blue: CGFloat(value & 0xFF) / 255.0,
        alpha: 1
      )
    }
    if trimmed.hasPrefix("rgba(") {
      let body = trimmed.dropFirst("rgba(".count).dropLast()
      let parts = body.split(separator: ",").map { Double($0.trimmingCharacters(in: .whitespaces)) ?? 0 }
      guard parts.count == 4 else { return .magenta }
      return UIColor(red: CGFloat(parts[0]) / 255.0, green: CGFloat(parts[1]) / 255.0, blue: CGFloat(parts[2]) / 255.0, alpha: CGFloat(parts[3]))
    }
    return .magenta
  }
}
```

- [ ] **Step 4: Register it on the module**

In `app/modules/pose-extractor/ios/PoseExtractorModule.swift`, add inside `definition()`, after the `extractStills` function:

```swift
    // Issue #44: draws pipeline's overlay plan onto a still the app already
    // grabbed, so no attempt image ever round-trips through the server to
    // get a skeleton on it. Takes a JSON string for the same reason
    // `extract` RETURNS one - one JSON.parse/stringify at the boundary,
    // never a bridge-specific shape.
    AsyncFunction("renderOverlay") { (imagePath: String, planJson: String, outPath: String) -> String in
      try OverlayRenderer.render(
        imageURL: PoseExtractorModule.fileURL(from: imagePath),
        planJson: planJson,
        outURL: PoseExtractorModule.fileURL(from: outPath)
      )
    }
```

`fileURL(from:)` is currently `private static`. Leave it private — the call site above is inside the same type.

- [ ] **Step 5: Declare it in the TypeScript binding**

In `app/modules/pose-extractor/src/PoseExtractorModule.ts`, add to the `PoseExtractorModule` class
declaration. NOT `PoseExtractor.types.ts` — that file is a one-line Expo boilerplate stub that nothing
imports; the declaration the app actually consumes (`app/lib/onDeviceExtraction.ts:18`) lives in
`PoseExtractorModule.ts`:

```ts
  /** Draws `pipeline`'s overlay plan (JSON) onto a local image and writes a
   * PNG to `outPath`, returning that path. The native side is a dumb
   * rasterizer - all geometry comes from `buildOverlayPlan`, shared with the
   * node-canvas renderer that draws the reference stills these sit beside
   * (issue #44). */
  renderOverlay(imagePath: string, planJson: string, outPath: string): Promise<string>;
```

- [ ] **Step 6: Run the tests and typecheck the Swift**

Run: `npm test --workspace app -- overlayRendererSource`
Expected: PASS (3 tests).

Then, on a Mac with Xcode:

```bash
swiftc -typecheck \
  -sdk "$(xcrun --sdk iphonesimulator --show-sdk-path)" \
  -target arm64-apple-ios15.0-simulator \
  app/modules/pose-extractor/ios/OverlayRenderer.swift
```

Expected: no output (success). This proves the file compiles; it proves nothing about what it draws. If `swiftc` is unavailable, record that in the commit rather than claiming the check passed.

- [ ] **Step 7: Commit**

Stage `app/modules/pose-extractor/ios/OverlayRenderer.swift`, `app/modules/pose-extractor/ios/PoseExtractorModule.swift`, `app/modules/pose-extractor/src/PoseExtractor.types.ts`, `app/lib/overlayRendererSource.test.ts`.
Message: `feat(app): add CoreGraphics overlay rasterizer to pose-extractor`

---

### Task 4: The app's rendering wrapper

**Files:**
- Create: `app/lib/overlayRender.ts`
- Test: `app/lib/overlayRender.test.ts`

**Interfaces:**
- Consumes: `buildOverlayPlan` (Task 1), `PoseExtractor.renderOverlay` (Task 3).
- Produces: `PhaseOverlayInput { stillPath: string; landmarks: Landmark[] }` and
  `renderPhaseOverlays(attemptId: string, phases: Record<Phase, PhaseOverlayInput>, side: Side, priorityJointFor: (phase: Phase) => string | null): Promise<Partial<Record<Phase, string>>>`.
  Both passes call this; Tasks 8 and 10 rely on these exact names.

- [ ] **Step 1: Write the failing test**

Create `app/lib/overlayRender.test.ts`:

```ts
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Landmark } from 'pipeline';

vi.mock('../modules/pose-extractor/src/PoseExtractorModule', () => ({
  default: { renderOverlay: vi.fn() },
}));
vi.mock('expo-file-system', () => ({
  Paths: { cache: { uri: 'file:///cache/' } },
  Directory: class {
    uri = 'file:///cache/overlay-renders/';
    exists = false;
    create = vi.fn();
  },
  File: class {
    uri: string;
    constructor(_dir: unknown, name: string) {
      this.uri = `file:///cache/overlay-renders/${name}`;
    }
  },
}));

import PoseExtractor from '../modules/pose-extractor/src/PoseExtractorModule';
import { renderPhaseOverlays } from './overlayRender';

const LANDMARKS: Landmark[] = Array.from({ length: 33 }, () => [0.5, 0.5, 0, 1]);

describe('renderPhaseOverlays', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(PoseExtractor.renderOverlay).mockImplementation(async (_i, _p, out) => out);
  });

  it('hands the native rasterizer a plan built by pipeline, one call per phase', async () => {
    const result = await renderPhaseOverlays(
      'attempt-1',
      { setup: { stillPath: 'file:///a.jpg', landmarks: LANDMARKS }, release: { stillPath: 'file:///b.jpg', landmarks: LANDMARKS } },
      'right',
      () => null,
    );

    expect(PoseExtractor.renderOverlay).toHaveBeenCalledTimes(2);
    const [imagePath, planJson] = vi.mocked(PoseExtractor.renderOverlay).mock.calls[0];
    expect(imagePath).toBe('file:///a.jpg');
    const plan = JSON.parse(planJson);
    expect(plan.strokes.length).toBeGreaterThan(0);
    expect(plan.circles).toEqual([]);
    expect(Object.keys(result).sort()).toEqual(['release', 'setup']);
  });

  it('passes each phase its OWN priority joint, so only flagged phases get a circle', async () => {
    await renderPhaseOverlays(
      'attempt-1',
      { setup: { stillPath: 'file:///a.jpg', landmarks: LANDMARKS }, release: { stillPath: 'file:///b.jpg', landmarks: LANDMARKS } },
      'right',
      (phase) => (phase === 'release' ? 'elbow' : null),
    );

    const byImage = new Map(
      vi.mocked(PoseExtractor.renderOverlay).mock.calls.map((c) => [c[0], JSON.parse(c[1])]),
    );
    expect(byImage.get('file:///a.jpg').circles).toEqual([]);
    expect(byImage.get('file:///b.jpg').circles).toHaveLength(1);
  });

  it('one phase failing does not take the others down', async () => {
    vi.mocked(PoseExtractor.renderOverlay).mockImplementation(async (image, _p, out) => {
      if (image === 'file:///a.jpg') throw new Error('bad jpeg');
      return out;
    });

    const result = await renderPhaseOverlays(
      'attempt-1',
      { setup: { stillPath: 'file:///a.jpg', landmarks: LANDMARKS }, release: { stillPath: 'file:///b.jpg', landmarks: LANDMARKS } },
      'right',
      () => null,
    );

    expect(result.setup).toBeUndefined();
    expect(result.release).toBeDefined();
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm test --workspace app -- overlayRender.test`
Expected: FAIL — `Failed to resolve import "./overlayRender"`.

- [ ] **Step 3: Write the implementation**

Create `app/lib/overlayRender.ts`:

```ts
// The app's one path from landmarks to a drawn image. Both passes go through
// it: the base skeleton right after on-device analysis, and the same
// skeleton plus a flaw-callout circle once coaching lands (issue #44,
// docs/PIPELINE.md §11).
//
// It builds the plan with `pipeline`'s buildOverlayPlan - the SAME function
// scripts/renderAnnotatedFrame.ts uses for the reference stills these sit
// beside on screen - and hands it to the native rasterizer as JSON. Nothing
// about what a skeleton looks like is decided here.
import { Directory, File, Paths } from 'expo-file-system';
import { buildOverlayPlan, type Landmark, type Phase, type Side } from 'pipeline';
import PoseExtractor from '../modules/pose-extractor/src/PoseExtractorModule';

export interface PhaseOverlayInput {
  /** Local `file://` path of the raw, un-annotated JPEG for this phase. */
  stillPath: string;
  /** Image-space landmarks of that phase's key frame - `FrameLandmarks.image`. */
  landmarks: Landmark[];
}

/** Rendered PNGs are upload scratch: once they are in `rendered-frames` the
 * app reads them back through a signed URL like any other client. `cache`,
 * not `document`, so the OS may reclaim them - unlike pendingStills.ts's
 * INPUTS, which must survive a restart. */
const RENDER_DIR = 'overlay-renders';

/**
 * One PNG per phase, drawn locally, returned as `file://` paths.
 *
 * `allSettled`, not `all`: a single bad phase must not cost the others.
 * That matches renderKeyFrameStills' own tolerance and the app's existing
 * "Not detected" fallback in AttemptComparisonCard - a missing still is a
 * visible, recoverable gap, never a failed attempt.
 */
export async function renderPhaseOverlays(
  attemptId: string,
  phases: Record<Phase, PhaseOverlayInput>,
  side: Side,
  priorityJointFor: (phase: Phase) => string | null,
): Promise<Partial<Record<Phase, string>>> {
  const dir = new Directory(Paths.cache, RENDER_DIR);
  if (!dir.exists) dir.create({ intermediates: true });

  const phaseNames = Object.keys(phases);
  const results = await Promise.allSettled(
    phaseNames.map(async (phase) => {
      const { stillPath, landmarks } = phases[phase];
      const plan = buildOverlayPlan(landmarks, side, priorityJointFor(phase));
      const out = new File(dir, `${attemptId}_${phase}.png`);
      return PoseExtractor.renderOverlay(stillPath, JSON.stringify(plan), out.uri);
    }),
  );

  const rendered: Partial<Record<Phase, string>> = {};
  results.forEach((result, i) => {
    if (result.status === 'fulfilled') {
      rendered[phaseNames[i]] = result.value;
    } else {
      console.warn(`[overlayRender] ${phaseNames[i]}: render failed, skipping that phase:`, result.reason);
    }
  });
  return rendered;
}
```

- [ ] **Step 4: Run the tests**

Run: `npm test --workspace app -- overlayRender.test`
Expected: PASS (3 tests).

- [ ] **Step 5: Commit**

Stage `app/lib/overlayRender.ts`, `app/lib/overlayRender.test.ts`.
Message: `feat(app): render overlays on device via the shared plan`

---

### Task 5: Signed upload URLs that can overwrite

**Files:**
- Modify: `supabase-client/src/SupabaseStore.ts:498-502`
- Test: `supabase-client/test/` (add to the existing storage test file; create `storagePaths.test.ts` if none covers this)

**Interfaces:**
- Produces: `createSignedUploadUrl(bucket: string, path: string, options?: { upsert?: boolean }): Promise<string>`. Task 6 calls it with `{ upsert: true }`.

Pass 2 overwrites the PNG pass 1 already wrote. Without `upsert` that PUT fails with "The resource already exists", and the callout would never appear on any attempt — silently, since a failed still is a tolerated skip everywhere else.

- [ ] **Step 1: Write the failing test**

Add to `supabase-client/test/batchReads.test.ts`, reusing that file's own `storeWith` helper and following `storageClient`'s pattern:

```ts
function uploadUrlClient() {
  const createSignedUploadUrl = vi.fn(async () => ({ data: { signedUrl: 'https://signed' }, error: null }));
  return { createSignedUploadUrl, client: { storage: { from: vi.fn(() => ({ createSignedUploadUrl })) } } };
}

describe('createSignedUploadUrl', () => {
  it('asks for an upsert-capable URL when told to, so pass 2 can overwrite pass 1', async () => {
    const { createSignedUploadUrl, client } = uploadUrlClient();

    await storeWith(client).createSignedUploadUrl('rendered-frames', 'skill/extraction/setup.png', { upsert: true });

    expect(createSignedUploadUrl).toHaveBeenCalledWith('skill/extraction/setup.png', { upsert: true });
  });

  it('defaults to a non-upsert URL, so an accidental double-write still fails loudly', async () => {
    const { createSignedUploadUrl, client } = uploadUrlClient();

    await storeWith(client).createSignedUploadUrl('video-clips', 'a/b/c.mov');

    expect(createSignedUploadUrl).toHaveBeenCalledWith('a/b/c.mov', undefined);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm test --workspace supabase-client`
Expected: FAIL — the current call passes no second argument.

- [ ] **Step 3: Write the implementation**

Replace the method body at `supabase-client/src/SupabaseStore.ts:498`:

```ts
  /** For the phone-uploads-directly-to-Storage step in docs/design/README.md's
   * system diagram - api/ mints this with the service key, the app PUTs the
   * bytes straight to the returned URL, the service key itself never reaches
   * the client. The returned URL already carries its one-time token; no
   * separate auth step needed on the PUT.
   *
   * `upsert` is required for issue #44's two-pass on-device rendering: pass 2
   * re-draws the SAME rendered-frames object pass 1 wrote, and Storage
   * rejects an upload over an existing object without it. Off by default, so
   * a path that is only ever written once still fails loudly if something
   * writes it twice. */
  async createSignedUploadUrl(bucket: string, path: string, options?: { upsert?: boolean }): Promise<string> {
    const { data, error } = await this.client.storage.from(bucket).createSignedUploadUrl(path, options);
    if (error) throw new Error(`createSignedUploadUrl(${bucket}/${path}): ${error.message}`);
    return data.signedUrl;
  }
```

- [ ] **Step 4: Run the tests**

Run: `npm test --workspace supabase-client`
Expected: PASS (18 existing + 2 new).

- [ ] **Step 5: Commit**

Stage `supabase-client/src/SupabaseStore.ts`, `supabase-client/test/`.
Message: `feat(supabase-client): allow upsert on signed upload URLs`

---

### Task 6: Point the API at `rendered-frames`, and add the pass-2 route

**Files:**
- Modify: `api/src/routes/attempts.ts`
- Test: `api/test/attempts.test.ts`

**Interfaces:**
- Consumes: `createSignedUploadUrl(..., { upsert: true })` (Task 5), `renderedFramePath`, `RENDERED_FRAMES_BUCKET` from `supabase-client`.
- Produces: `POST /v1/attempts/:id/submit-extraction` returning `{ status, extractionId, stillUploadUrls }` where the URLs point at `rendered-frames`; and `POST /v1/attempts/:id/still-upload-urls` returning `{ stillUploadUrls }`. Task 10's client calls both.

- [ ] **Step 1: Write the failing tests**

Add to `api/test/attempts.test.ts`:

```ts
it('mints upload URLs into rendered-frames, keyed by the extraction it just created', async () => {
  // ...existing valid-attempt setup, then:
  expect(store.createSignedUploadUrl).toHaveBeenCalledWith(
    'rendered-frames',
    'basketball-free-throw/extraction-1/setup.png',
    { upsert: true },
  );
  expect(store.createSignedUploadUrl).not.toHaveBeenCalledWith('attempt-stills', expect.anything(), expect.anything());
});

it('no longer exposes POST /submit - nothing renders server-side', async () => {
  const response = await app.inject({ method: 'POST', url: '/v1/attempts/clip-1/submit' });
  expect(response.statusCode).toBe(404);
});

it('mints a FRESH set of upload URLs for the callout pass', async () => {
  const response = await app.inject({ method: 'POST', url: '/v1/attempts/clip-1/still-upload-urls' });
  expect(response.statusCode).toBe(200);
  expect(Object.keys(response.json().stillUploadUrls).sort()).toEqual(['dip', 'followThrough', 'release', 'setup']);
});

it('404s the callout-pass URLs when the attempt has no extraction yet', async () => {
  store.getLatestPoseExtractionSummary = vi.fn().mockResolvedValue(null);
  const response = await app.inject({ method: 'POST', url: '/v1/attempts/clip-1/still-upload-urls' });
  expect(response.statusCode).toBe(404);
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npm test --workspace api`
Expected: FAIL — the URLs still target `attempt-stills`, `/submit` still returns 200, and `/still-upload-urls` 404s for the wrong reason.

- [ ] **Step 3: Rewrite the minting helper**

In `api/src/routes/attempts.ts`, replace the import line and `mintStillUploadUrls`:

```ts
import { SupabaseStore, QueueStore, RENDERED_FRAMES_BUCKET, videoClipPath, renderedFramePath, type AttemptEvaluationRow, type PoseExtractionSummary, type VideoClipRow } from 'supabase-client';
```

```ts
/** One signed upload URL per phase THIS attempt resolved, pointing straight
 * at `rendered-frames` - the app draws its own overlays now (issue #44) and
 * uploads finished PNGs, so there is no raw-still bucket and no worker in
 * between. Keyed by `pose_extractions.id`, not `video_clips.id`: unlike the
 * raw stills this replaces, these are written AFTER submit-extraction has
 * created the extraction row, so the id exists and `rendered-frames`' own
 * read policy (which scopes on exactly that id) applies unchanged.
 *
 * `upsert: true` because the app writes each path TWICE - base skeleton
 * first, then the same still re-drawn with the flaw callout once coaching
 * lands.
 *
 * `phases` comes from the analysis just run, never a hardcoded list: the app
 * iterates the KEYS of what this returns to decide what to render and
 * upload, and GET /v1/attempts signs by the extraction's own key_frames, so
 * a phase vocabulary invented here would break both ends at once. */
async function mintStillUploadUrls(store: SupabaseStore, skill: string, extractionId: string, phases: Phases): Promise<Record<Phase, string>> {
  await store.ensureBucket(RENDERED_FRAMES_BUCKET);
  const entries = await Promise.all(
    Object.keys(phases).map(
      async (phase) =>
        [phase, await store.createSignedUploadUrl(RENDERED_FRAMES_BUCKET, renderedFramePath(skill, extractionId, phase), { upsert: true })] as const,
    ),
  );
  return Object.fromEntries(entries) as Record<Phase, string>;
}
```

- [ ] **Step 4: Update the call site and delete `/submit`**

In the `submit-extraction` handler, change the minting call to use the extraction's id:

```ts
      const stillUploadUrls = await mintStillUploadUrls(store, skill, extraction.id, result.phases);
      return reply.send({ status: 'analyzing', extractionId: extraction.id, stillUploadUrls });
```

Delete the entire `app.post<{ Params: { id: string } }>('/v1/attempts/:id/submit', ...)` handler and its doc comment, and the `const RENDER_STILLS_JOBS_QUEUE = 'render_stills_jobs';` line.

- [ ] **Step 5: Add the pass-2 route**

Add after the `submit-extraction` route:

```ts
  // Pass 2's upload URLs. A separate route rather than reusing
  // submit-extraction's response because a Supabase signed upload token is
  // SINGLE-USE: the callout render happens ~15s later, after coaching, and
  // needs its own set. Looks the extraction up rather than taking it from the
  // client - the app should not be trusted to name the storage prefix it
  // writes to.
  app.post<{ Params: { id: string } }>('/v1/attempts/:id/still-upload-urls', async (req, reply) => {
    const clip = await store.getVideoClipById(req.params.id);
    if (!clip || clip.role !== 'attempt') return reply.code(404).send({ error: 'no such attempt' });

    const extraction = await store.getLatestPoseExtractionSummary(clip.id);
    if (!extraction) return reply.code(404).send({ error: 'no extraction for this attempt yet' });

    const stillUploadUrls = await mintStillUploadUrls(store, clip.skill, extraction.id, extraction.key_frames);
    return reply.send({ stillUploadUrls });
  });
```

- [ ] **Step 6: Run the tests**

Run: `npm test --workspace api`
Expected: PASS (29 existing, adjusted, + 4 new). The existing "bounded round trips" test must still pass — this task adds no per-row work to the list endpoint.

- [ ] **Step 7: Commit**

Stage `api/src/routes/attempts.ts`, `api/test/attempts.test.ts`.
Message: `feat(api): mint rendered-frames upload URLs, drop the render queue route`

---

### Task 7: Persist pass 2's inputs

**Files:**
- Create: `app/lib/pendingStills.ts`
- Test: `app/lib/pendingStills.test.ts`

**Interfaces:**
- Produces: `PendingStills { skill: string; extractionId: string; side: Side; createdAt: number; phases: Record<Phase, { stillPath: string; landmarks: Landmark[] }> }`, `savePendingStills(attemptId, inputs)`, `readPendingStills(attemptId): PendingStills | null`, `clearPendingStills(attemptId)`, `listPendingAttemptIds(): string[]`. Tasks 8, 9 and 10 use all four.

Without this, pass 2 depends on the iOS temp directory and in-memory state surviving the ~15–20s coaching window. It usually does; when it does not, the callout is lost permanently, because `GET /v1/attempts` deliberately never returns `landmarks` and re-extracting costs minutes of MediaPipe inference.

- [ ] **Step 1: Write the failing test**

Create `app/lib/pendingStills.test.ts`:

```ts
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Landmark } from 'pipeline';

// An in-memory stand-in for expo-file-system's sync Directory/File API. Real
// enough to exercise the directory layout - which is the thing that can be
// wrong - without a filesystem.
const tree = new Map<string, string>();
const dirs = new Set<string>();

vi.mock('expo-file-system', () => {
  class Directory {
    uri: string;
    constructor(...parts: Array<{ uri: string } | string>) {
      this.uri = parts.map((p) => (typeof p === 'string' ? p : p.uri)).join('/').replace(/\/+/g, '/');
    }
    get name() { return this.uri.split('/').filter(Boolean).pop() ?? ''; }
    get exists() { return dirs.has(this.uri); }
    create() { dirs.add(this.uri); }
    delete() {
      dirs.delete(this.uri);
      for (const key of [...tree.keys()]) if (key.startsWith(this.uri)) tree.delete(key);
      for (const key of [...dirs]) if (key.startsWith(this.uri)) dirs.delete(key);
    }
    list() { return [...dirs].filter((d) => d !== this.uri && d.startsWith(this.uri)).map((d) => new Directory(d)); }
  }
  class File {
    uri: string;
    constructor(dir: { uri: string } | string, name?: string) {
      this.uri = name ? `${typeof dir === 'string' ? dir : dir.uri}/${name}`.replace(/\/+/g, '/') : String(dir);
    }
    get name() { return this.uri.split('/').pop() ?? ''; }
    get exists() { return tree.has(this.uri); }
    write(content: string) { tree.set(this.uri, content); }
    textSync() {
      const value = tree.get(this.uri);
      if (value === undefined) throw new Error(`no such file ${this.uri}`);
      return value;
    }
    moveSync(dest: { uri: string }) { tree.set(dest.uri, tree.get(this.uri) ?? 'jpeg'); tree.delete(this.uri); }
  }
  return { Directory, File, Paths: { document: { uri: 'file:///doc' } } };
});

import { clearPendingStills, listPendingAttemptIds, readPendingStills, savePendingStills } from './pendingStills';

const LANDMARKS: Landmark[] = Array.from({ length: 33 }, () => [0.5, 0.5, 0, 1]);

function inputs() {
  return {
    skill: 'basketball-free-throw',
    extractionId: 'extraction-1',
    side: 'right' as const,
    createdAt: 1_757_000_000_000,
    phases: {
      setup: { stillPath: 'file:///tmp/uuid/0.jpg', landmarks: LANDMARKS },
      release: { stillPath: 'file:///tmp/uuid/1200.jpg', landmarks: LANDMARKS },
    },
  };
}

describe('pendingStills', () => {
  beforeEach(() => {
    tree.clear();
    dirs.clear();
    tree.set('file:///tmp/uuid/0.jpg', 'jpeg-a');
    tree.set('file:///tmp/uuid/1200.jpg', 'jpeg-b');
  });

  it('round-trips inputs, with the stills moved under the attempt id', () => {
    savePendingStills('attempt-1', inputs());
    const read = readPendingStills('attempt-1');

    expect(read?.extractionId).toBe('extraction-1');
    expect(read?.side).toBe('right');
    expect(read?.phases.setup.landmarks).toHaveLength(33);
    expect(read?.phases.setup.stillPath).toContain('/pending-stills/attempt-1/setup.jpg');
    // moved, not copied - nothing should be left at the temp path
    expect(tree.has('file:///tmp/uuid/0.jpg')).toBe(false);
  });

  it('returns null for an attempt it never saved, rather than throwing', () => {
    expect(readPendingStills('nope')).toBeNull();
  });

  it('clears everything for one attempt and leaves others alone', () => {
    savePendingStills('attempt-1', inputs());
    savePendingStills('attempt-2', inputs());

    clearPendingStills('attempt-1');

    expect(readPendingStills('attempt-1')).toBeNull();
    expect(readPendingStills('attempt-2')).not.toBeNull();
  });

  it('clearing an attempt that was never saved is a no-op, not an error', () => {
    expect(() => clearPendingStills('nope')).not.toThrow();
  });

  it('lists exactly the attempts still awaiting a callout', () => {
    savePendingStills('attempt-1', inputs());
    savePendingStills('attempt-2', inputs());
    clearPendingStills('attempt-1');

    expect(listPendingAttemptIds()).toEqual(['attempt-2']);
  });

  it('never throws out of save - a storage hiccup must not fail the attempt', () => {
    expect(() => savePendingStills('attempt-3', { ...inputs(), phases: { setup: { stillPath: 'file:///gone.jpg', landmarks: LANDMARKS } } })).not.toThrow();
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm test --workspace app -- pendingStills`
Expected: FAIL — `Failed to resolve import "./pendingStills"`.

- [ ] **Step 3: Write the implementation**

Create `app/lib/pendingStills.ts`:

```ts
// Everything the flaw-callout pass needs, on disk, so it survives the app
// being navigated away from, backgrounded, or killed during the ~15-20s the
// coach takes (ADR 0012).
//
// Why on disk at all: pass 2 needs the four raw JPEGs and the key-frame
// landmarks. PoseExtractor.extractStills writes its JPEGs into the OS temp
// directory, which is purgeable, and the landmarks exist only in memory.
// Lose either and the callout is gone PERMANENTLY - not merely deferred -
// because GET /v1/attempts deliberately never selects `landmarks` (2.73 MB
// per row, TOASTed; it is what timed out the history list), so the app
// cannot fetch back the coordinates to re-draw, and re-extracting from the
// still-local video would cost minutes of MediaPipe inference to recover one
// circle. ~0.8 MB per in-flight attempt is the cheap side of that trade.
//
// Same move as localVideoStorage.ts, and the same reasoning: out of a
// location the OS can reclaim, into Documents, which both platforms document
// as not cleared automatically.
import { Directory, File, Paths } from 'expo-file-system';
import type { Landmark, Phase, Side } from 'pipeline';

const ROOT = 'pending-stills';
const INPUTS_FILE = 'inputs.json';

export interface PendingPhase {
  /** Local `file://` path of the raw JPEG, after the move into Documents. */
  stillPath: string;
  landmarks: Landmark[];
}

export interface PendingStills {
  skill: string;
  extractionId: string;
  side: Side;
  /** Epoch ms, written at save time. The resume sweep uses this rather than
   * a filesystem mtime, which is not exposed uniformly and is not worth a
   * native call to read. */
  createdAt: number;
  phases: Record<Phase, PendingPhase>;
}

function rootDir(): Directory {
  const dir = new Directory(Paths.document, ROOT);
  if (!dir.exists) dir.create({ intermediates: true });
  return dir;
}

function attemptDir(attemptId: string): Directory {
  return new Directory(rootDir(), attemptId);
}

/**
 * Moves this attempt's raw stills into Documents and writes the metadata
 * beside them:
 *
 *   Paths.document/pending-stills/<attemptId>/<phase>.jpg
 *   Paths.document/pending-stills/<attemptId>/inputs.json
 *
 * Best-effort, like `persistRecordingLocally`: a failure here is logged and
 * swallowed rather than thrown. Pass 1 has already rendered and is about to
 * upload; failing the whole attempt over a lost RETRY guarantee would trade
 * a small degradation for a total one.
 *
 * `moveSync`, not `copy`: no reason to hold two copies of four JPEGs, and
 * nothing needs the temp path again once this returns.
 */
export function savePendingStills(attemptId: string, inputs: PendingStills): void {
  try {
    const dir = attemptDir(attemptId);
    if (!dir.exists) dir.create({ intermediates: true });

    const phases: Record<Phase, PendingPhase> = {};
    for (const [phase, { stillPath, landmarks }] of Object.entries(inputs.phases)) {
      const dest = new File(dir, `${phase}.jpg`);
      new File(stillPath).moveSync(dest);
      phases[phase] = { stillPath: dest.uri, landmarks };
    }

    new File(dir, INPUTS_FILE).write(JSON.stringify({ ...inputs, phases }));
  } catch (err) {
    console.warn(`[pendingStills] could not persist inputs for ${attemptId}; the callout pass will not survive a restart:`, err);
  }
}

/** Null when this attempt has nothing pending - already rendered, never
 * saved, or cleared. Callers treat null as "nothing to do", never an error. */
export function readPendingStills(attemptId: string): PendingStills | null {
  try {
    const file = new File(attemptDir(attemptId), INPUTS_FILE);
    if (!file.exists) return null;
    return JSON.parse(file.textSync()) as PendingStills;
  } catch (err) {
    console.warn(`[pendingStills] unreadable inputs for ${attemptId}, treating as absent:`, err);
    return null;
  }
}

/** Call ONLY after the callout upload has actually succeeded. Clearing
 * early is what turns a retryable failure into a permanent one. */
export function clearPendingStills(attemptId: string): void {
  try {
    const dir = attemptDir(attemptId);
    if (dir.exists) dir.delete();
  } catch (err) {
    console.warn(`[pendingStills] could not clear ${attemptId}:`, err);
  }
}

/** Every attempt still awaiting a callout. Drives the resume pass on launch,
 * which is also the only cleanup this directory has - see
 * components/CalloutRenderer.tsx. */
export function listPendingAttemptIds(): string[] {
  try {
    return rootDir()
      .list()
      .filter((entry): entry is Directory => entry instanceof Directory)
      .map((entry) => entry.name)
      .filter(Boolean);
  } catch (err) {
    console.warn('[pendingStills] could not list pending attempts:', err);
    return [];
  }
}
```

- [ ] **Step 4: Run the tests**

Run: `npm test --workspace app -- pendingStills`
Expected: PASS (6 tests).

- [ ] **Step 5: Commit**

Stage `app/lib/pendingStills.ts`, `app/lib/pendingStills.test.ts`.
Message: `feat(app): persist the callout pass's inputs across restarts`

---

### Task 8: The callout pass, as one function with two callers

**Files:**
- Create: `app/lib/renderCallout.ts`
- Modify: `app/lib/api.ts`
- Test: `app/lib/renderCallout.test.ts`

**Interfaces:**
- Consumes: `readPendingStills`, `clearPendingStills` (Task 7), `renderPhaseOverlays` (Task 4), `uploadFile` (`app/lib/upload.ts`, unchanged).
- Produces: `getStillUploadUrls(attemptId: string): Promise<{ stillUploadUrls: Record<Phase, string> }>` in `api.ts`, and `renderCallout(attemptId: string, coachOutput: CoachOutput): Promise<void>`. Task 9 calls `renderCallout` from both its triggers.

- [ ] **Step 1: Add the API client function**

In `app/lib/api.ts`, delete `submitAttempt` (its route is gone as of Task 6) and add:

```ts
/** A FRESH set of signed upload URLs for the flaw-callout pass. Separate
 * from submit-extraction's set because a Supabase signed upload token is
 * single-use, and pass 2 runs ~15s later, after coaching (issue #44). */
export async function getStillUploadUrls(attemptId: string): Promise<{ stillUploadUrls: Record<Phase, string> }> {
  return request(`/v1/attempts/${attemptId}/still-upload-urls`, { method: 'POST' });
}
```

- [ ] **Step 2: Write the failing test**

Create `app/lib/renderCallout.test.ts`:

```ts
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Landmark } from 'pipeline';

vi.mock('./pendingStills', () => ({ readPendingStills: vi.fn(), clearPendingStills: vi.fn() }));
vi.mock('./overlayRender', () => ({ renderPhaseOverlays: vi.fn() }));
vi.mock('./upload', () => ({ uploadFile: vi.fn() }));
vi.mock('./api', () => ({ getStillUploadUrls: vi.fn() }));

import { getStillUploadUrls, type CoachOutput } from './api';
import { renderPhaseOverlays } from './overlayRender';
import { clearPendingStills, readPendingStills } from './pendingStills';
import { uploadFile } from './upload';
import { renderCallout } from './renderCallout';

const LANDMARKS: Landmark[] = Array.from({ length: 33 }, () => [0.5, 0.5, 0, 1]);

const PENDING = {
  skill: 'basketball-free-throw',
  extractionId: 'extraction-1',
  side: 'right' as const,
  createdAt: 0,
  phases: {
    setup: { stillPath: 'file:///doc/pending-stills/a/setup.jpg', landmarks: LANDMARKS },
    release: { stillPath: 'file:///doc/pending-stills/a/release.jpg', landmarks: LANDMARKS },
  },
};

const COACH: CoachOutput = {
  source: 'claude',
  perPhaseFeedback: { release: { feedback: 'elbow flares', priorityJoint: 'elbow' }, setup: { feedback: 'fine', priorityJoint: null } },
  overallFeedback: 'ok',
  drillNames: [],
  progressNote: null,
};

describe('renderCallout', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(readPendingStills).mockReturnValue(PENDING);
    vi.mocked(getStillUploadUrls).mockResolvedValue({ stillUploadUrls: { setup: 'https://up/setup', release: 'https://up/release' } });
    vi.mocked(renderPhaseOverlays).mockResolvedValue({ setup: 'file:///setup.png', release: 'file:///release.png' });
    vi.mocked(uploadFile).mockResolvedValue(undefined);
  });

  it('does nothing when the attempt has nothing pending', async () => {
    vi.mocked(readPendingStills).mockReturnValue(null);
    await renderCallout('attempt-1', COACH);
    expect(getStillUploadUrls).not.toHaveBeenCalled();
    expect(renderPhaseOverlays).not.toHaveBeenCalled();
  });

  it("draws each phase's own priority joint and uploads the results", async () => {
    await renderCallout('attempt-1', COACH);

    const priorityJointFor = vi.mocked(renderPhaseOverlays).mock.calls[0][3];
    expect(priorityJointFor('release')).toBe('elbow');
    expect(priorityJointFor('setup')).toBeNull();
    expect(uploadFile).toHaveBeenCalledTimes(2);
    expect(uploadFile).toHaveBeenCalledWith('file:///release.png', 'https://up/release', 'image/png');
  });

  it('clears the pending inputs ONLY after every upload succeeds', async () => {
    await renderCallout('attempt-1', COACH);
    expect(clearPendingStills).toHaveBeenCalledWith('attempt-1');
  });

  it('leaves the pending inputs in place when an upload fails, so the next launch retries', async () => {
    vi.mocked(uploadFile).mockRejectedValueOnce(new Error('offline'));
    await expect(renderCallout('attempt-1', COACH)).rejects.toThrow('offline');
    expect(clearPendingStills).not.toHaveBeenCalled();
  });

  it('leaves the pending inputs in place when the render fails', async () => {
    vi.mocked(renderPhaseOverlays).mockRejectedValue(new Error('no rasterizer'));
    await expect(renderCallout('attempt-1', COACH)).rejects.toThrow('no rasterizer');
    expect(clearPendingStills).not.toHaveBeenCalled();
  });

  it('skips a phase the server did not mint a URL for, rather than uploading nowhere', async () => {
    vi.mocked(getStillUploadUrls).mockResolvedValue({ stillUploadUrls: { release: 'https://up/release' } });
    await renderCallout('attempt-1', COACH);
    expect(uploadFile).toHaveBeenCalledTimes(1);
    expect(uploadFile).toHaveBeenCalledWith('file:///release.png', 'https://up/release', 'image/png');
  });
});
```

- [ ] **Step 3: Run tests to verify they fail**

Run: `npm test --workspace app -- renderCallout`
Expected: FAIL — `Failed to resolve import "./renderCallout"`.

- [ ] **Step 4: Write the implementation**

Create `app/lib/renderCallout.ts`:

```ts
// Pass 2 of docs/PIPELINE.md §11's two-pass rendering, on device: re-draw
// each phase's still with a circle around the joint the coach flagged, and
// overwrite the base skeleton already in `rendered-frames`.
//
// ONE implementation, two callers - the live watcher and the on-launch
// resume, both in components/CalloutRenderer.tsx. Splitting them would be
// two code paths doing the same delicate thing (render, upload, and only
// THEN forget the inputs), and the rarely-exercised one would rot.
import { getStillUploadUrls, type CoachOutput } from './api';
import { renderPhaseOverlays } from './overlayRender';
import { clearPendingStills, readPendingStills } from './pendingStills';
import { uploadFile } from './upload';

/**
 * Renders and uploads the flaw-callout pass for one attempt, then forgets it.
 *
 * THROWS on failure, deliberately, and leaves the persisted inputs alone
 * when it does: `clearPendingStills` is the last statement, reached only
 * when every upload resolved. That ordering IS the retry guarantee - a
 * failure here costs a deferral (the next launch picks it up), not the
 * callout. Clearing earlier, or swallowing the error, converts a recoverable
 * failure into a permanent one, which is exactly the bug this whole
 * persistence layer exists to prevent.
 *
 * A no-op when nothing is pending: already rendered, or an attempt from
 * before this shipped.
 */
export async function renderCallout(attemptId: string, coachOutput: CoachOutput): Promise<void> {
  const pending = readPendingStills(attemptId);
  if (!pending) return;

  const { stillUploadUrls } = await getStillUploadUrls(attemptId);

  const rendered = await renderPhaseOverlays(
    attemptId,
    pending.phases,
    pending.side,
    (phase) => coachOutput.perPhaseFeedback[phase]?.priorityJoint ?? null,
  );

  await Promise.all(
    Object.entries(rendered).flatMap(([phase, localPath]) => {
      const url = stillUploadUrls[phase];
      // A phase with no minted URL means the server's key_frames and this
      // attempt's rendered phases disagree - skip it rather than invent a
      // path. Never silent: the warning names both sides.
      if (!url || !localPath) {
        console.warn(`[renderCallout] ${attemptId}/${phase}: no upload URL for a rendered still, skipping`);
        return [];
      }
      return [uploadFile(localPath, url, 'image/png')];
    }),
  );

  clearPendingStills(attemptId);
}
```

- [ ] **Step 5: Run the tests**

Run: `npm test --workspace app -- renderCallout`
Expected: PASS (6 tests).

- [ ] **Step 6: Commit**

Stage `app/lib/renderCallout.ts`, `app/lib/renderCallout.test.ts`, `app/lib/api.ts`.
Message: `feat(app): render and upload the flaw callout on device`

---

### Task 9: An owner that outlives every screen

**Files:**
- Create: `app/components/CalloutRenderer.tsx`
- Modify: `app/app/_layout.tsx`
- Test: `app/components/CalloutRenderer.test.ts`

**Interfaces:**
- Consumes: `renderCallout` (Task 8), `listPendingAttemptIds`/`readPendingStills`/`clearPendingStills` (Task 7), `getAttempt` (`api.ts`).
- Produces: `<CalloutRenderer attemptId={string | null} />`, and the exported `resolvePending(attemptId, now)` helper the tests drive directly.

`useAttemptPolling`'s effect cleanup cancels on unmount, so anything hung off `session.tsx` dies the moment the user taps back to record another attempt — an ordinary thing to do inside a 15-second window, and the most likely way the callout gets lost. Mounting the owner in `_layout.tsx` fixes that outright.

- [ ] **Step 1: Write the failing test**

Create `app/components/CalloutRenderer.test.ts`:

```ts
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../lib/renderCallout', () => ({ renderCallout: vi.fn() }));
vi.mock('../lib/pendingStills', () => ({
  listPendingAttemptIds: vi.fn(),
  readPendingStills: vi.fn(),
  clearPendingStills: vi.fn(),
}));
vi.mock('../lib/api', () => ({ getAttempt: vi.fn() }));

import { getAttempt } from '../lib/api';
import { clearPendingStills, readPendingStills } from '../lib/pendingStills';
import { renderCallout } from '../lib/renderCallout';
import { resolvePending, STALE_AFTER_MS } from './CalloutRenderer';

const NOW = 1_757_000_000_000;
const COACH = { source: 'claude' as const, perPhaseFeedback: {}, overallFeedback: 'ok', drillNames: [], progressNote: null };

function attempt(status: string, coachOutput: unknown = COACH) {
  return { attemptId: 'a1', status, coachOutput } as never;
}

describe('resolvePending', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(readPendingStills).mockReturnValue({ skill: 's', extractionId: 'e', side: 'right', createdAt: NOW, phases: {} } as never);
  });

  it('renders and clears a completed attempt', async () => {
    vi.mocked(getAttempt).mockResolvedValue(attempt('complete'));
    await resolvePending('a1', NOW);
    expect(renderCallout).toHaveBeenCalledWith('a1', COACH);
  });

  it('clears an invalid attempt without rendering - there is no coaching to draw', async () => {
    vi.mocked(getAttempt).mockResolvedValue(attempt('invalid', null));
    await resolvePending('a1', NOW);
    expect(renderCallout).not.toHaveBeenCalled();
    expect(clearPendingStills).toHaveBeenCalledWith('a1');
  });

  it('clears an errored attempt without rendering', async () => {
    vi.mocked(getAttempt).mockResolvedValue(attempt('error', null));
    await resolvePending('a1', NOW);
    expect(renderCallout).not.toHaveBeenCalled();
    expect(clearPendingStills).toHaveBeenCalledWith('a1');
  });

  it('leaves a still-processing attempt alone for the live watcher', async () => {
    vi.mocked(getAttempt).mockResolvedValue(attempt('analyzing', null));
    await resolvePending('a1', NOW);
    expect(renderCallout).not.toHaveBeenCalled();
    expect(clearPendingStills).not.toHaveBeenCalled();
  });

  it('leaves a complete-but-uncoached attempt alone rather than clearing its inputs', async () => {
    vi.mocked(getAttempt).mockResolvedValue(attempt('complete', null));
    await resolvePending('a1', NOW);
    expect(renderCallout).not.toHaveBeenCalled();
    expect(clearPendingStills).not.toHaveBeenCalled();
  });

  it('sweeps an unreachable attempt once it is older than the stale window', async () => {
    vi.mocked(getAttempt).mockRejectedValue(new Error('404'));
    vi.mocked(readPendingStills).mockReturnValue({ createdAt: NOW - STALE_AFTER_MS - 1 } as never);
    await resolvePending('a1', NOW);
    expect(clearPendingStills).toHaveBeenCalledWith('a1');
  });

  it('keeps an unreachable but RECENT attempt - offline is not the same as gone', async () => {
    vi.mocked(getAttempt).mockRejectedValue(new Error('network'));
    vi.mocked(readPendingStills).mockReturnValue({ createdAt: NOW - 1000 } as never);
    await resolvePending('a1', NOW);
    expect(clearPendingStills).not.toHaveBeenCalled();
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm test --workspace app -- CalloutRenderer`
Expected: FAIL — `Failed to resolve import "./CalloutRenderer"`.

- [ ] **Step 3: Write the implementation**

Create `app/components/CalloutRenderer.tsx`:

```tsx
// Owns the flaw-callout pass, and renders nothing.
//
// It lives in app/_layout.tsx rather than in session.tsx on purpose.
// useAttemptPolling's effect cleanup sets `cancelled = true` and clears its
// timeout on unmount, so anything hanging off that poll is bound to
// session.tsx being MOUNTED, not to the app being alive - and tapping back
// to record another attempt inside the ~15s coaching window is an ordinary
// thing to do. Mounted here, this survives every navigation.
//
// Two triggers, one implementation (lib/renderCallout.ts):
//   live   - the attempt just submitted, watched until it completes
//   resume - anything left pending from a previous launch, resolved once on
//            mount. This doubles as the ONLY cleanup pending-stills has,
//            which is why it decides per status rather than just deleting.
import { useEffect, useRef } from 'react';
import { getAttempt } from '../lib/api';
import { clearPendingStills, listPendingAttemptIds, readPendingStills } from '../lib/pendingStills';
import { renderCallout } from '../lib/renderCallout';
import { useAttemptPolling } from '../lib/useAttemptPolling';

/** How long a pending attempt the server will not talk about may sit before
 * it is swept. Generous on purpose: an unreachable server is far more often
 * a plane, a tunnel, or a laptop that is not running `api` than it is a
 * genuinely vanished attempt, and sweeping early destroys the inputs. */
export const STALE_AFTER_MS = 24 * 60 * 60 * 1000;

const TERMINAL_WITHOUT_COACHING = new Set(['invalid', 'error']);

/**
 * Decides what one pending attempt deserves, and acts on it.
 *
 * Exported for its own tests: this dispatch is the whole of the resume
 * behaviour AND the whole of the cleanup story, and every branch is a
 * different kind of loss if it is wrong - a wrong `clear` destroys the
 * inputs, a wrong `keep` leaks ~0.8 MB forever.
 */
export async function resolvePending(attemptId: string, now: number): Promise<void> {
  let attempt;
  try {
    attempt = await getAttempt(attemptId);
  } catch (err) {
    const pending = readPendingStills(attemptId);
    if (pending && now - pending.createdAt > STALE_AFTER_MS) {
      console.warn(`[CalloutRenderer] ${attemptId} unreachable and older than the stale window, sweeping:`, err);
      clearPendingStills(attemptId);
    }
    return;
  }

  if (attempt.status === 'complete' && attempt.coachOutput) {
    await renderCallout(attemptId, attempt.coachOutput);
    return;
  }
  // No coaching will ever arrive for these, so the inputs are dead weight.
  if (TERMINAL_WITHOUT_COACHING.has(attempt.status ?? '')) {
    clearPendingStills(attemptId);
    return;
  }
  // Still processing, or complete but not yet coached - leave it for the
  // live watcher below, or for the next launch.
}

export default function CalloutRenderer({ attemptId }: { attemptId: string | null }): null {
  const { attempt } = useAttemptPolling(attemptId);
  const renderedRef = useRef<string | null>(null);

  // Live: the attempt just submitted. Guarded by a ref rather than by state
  // because polling keeps returning the same completed attempt, and
  // renderCallout is not free - it renders four images and uploads them.
  useEffect(() => {
    if (!attemptId || attempt?.status !== 'complete' || !attempt.coachOutput) return;
    if (renderedRef.current === attemptId) return;
    renderedRef.current = attemptId;
    renderCallout(attemptId, attempt.coachOutput).catch((err) =>
      // Not fatal and not retried here: the persisted inputs are still on
      // disk (renderCallout only clears them on success), so the next launch
      // picks this up. Meanwhile the base skeleton still is already correct.
      console.warn(`[CalloutRenderer] live callout render failed for ${attemptId}, deferring to the next launch:`, err),
    );
  }, [attemptId, attempt?.status, attempt?.coachOutput]);

  // Resume: once, on mount. Skips the live attempt, which the effect above owns.
  useEffect(() => {
    const now = Date.now();
    for (const pendingId of listPendingAttemptIds()) {
      if (pendingId === attemptId) continue;
      resolvePending(pendingId, now).catch((err) =>
        console.warn(`[CalloutRenderer] could not resolve pending attempt ${pendingId}:`, err),
      );
    }
    // Deliberately mount-only: this is a catch-up pass over what a PREVIOUS
    // launch left behind, not something to re-run when `attemptId` changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return null;
}
```

- [ ] **Step 4: Mount it in the layout**

In `app/app/_layout.tsx`, add the import and render it inside the fragment, after `</Stack>`:

```tsx
import { useGlobalSearchParams } from 'expo-router';
import CalloutRenderer from '../components/CalloutRenderer';
```

```tsx
      {/* Renders nothing. Mounted here rather than in session.tsx so the
          flaw-callout pass survives the user navigating away mid-coaching -
          see the component's own doc comment. */}
      <CalloutRenderer attemptId={justSubmittedAttemptId ?? null} />
```

with, inside `RootLayout`:

```tsx
  // GLOBAL, not local: useLocalSearchParams resolves against the CALLING
  // segment, so a root layout does not see a child screen's params and this
  // would be permanently undefined - the live watcher would never fire and
  // every callout would silently fall through to the next-launch resume.
  const { justSubmittedAttemptId } = useGlobalSearchParams<{ justSubmittedAttemptId?: string }>();
```

- [ ] **Step 5: Run the tests**

Run: `npm test --workspace app`
Expected: PASS — 47 existing plus everything added in Tasks 3, 4, 7, 8 and this one.

- [ ] **Step 6: Commit**

Stage `app/components/CalloutRenderer.tsx`, `app/components/CalloutRenderer.test.ts`, `app/app/_layout.tsx`.
Message: `feat(app): own the callout pass above the navigation stack`

---

### Task 10: Wire pass 1 into the record flow

**Files:**
- Modify: `app/app/index.tsx:266-334`
- Test: `app/lib/api.test.ts` (adjust for the deleted `submitAttempt`)

**Interfaces:**
- Consumes: `renderPhaseOverlays` (Task 4), `savePendingStills` (Task 7), `submitOnDeviceExtraction` (Task 6's response shape), `uploadFile`.

- [ ] **Step 1: Replace the upload leg**

In `app/app/index.tsx`, update the imports:

```ts
import { createAttempt, getReferenceBand, getSkillContent, listSkills, submitOnDeviceExtraction } from '../lib/api';
import { renderPhaseOverlays } from '../lib/overlayRender';
import { savePendingStills } from '../lib/pendingStills';
```

(`submitAttempt` is gone.)

Replace everything from `const phases = Object.keys(stillUploadUrls) as Phase[];` through `await submitAttempt(attemptId);` with:

```ts
      const phases = Object.keys(stillUploadUrls) as Phase[];
      setStage('uploading');

      // Persist BEFORE rendering: these four JPEGs are about to be moved out
      // of PoseExtractor's temp directory, and everything pass 2 needs -
      // stills, landmarks, side - has to survive this screen going away.
      // Best-effort, so a storage failure costs the callout's retry
      // guarantee, never the attempt (see pendingStills.ts).
      savePendingStills(attemptId, {
        skill,
        extractionId: submitResult.extractionId!,
        side: analysis.side,
        createdAt: Date.now(),
        phases: Object.fromEntries(
          phases.map((phase) => [phase, { stillPath: localStills[phase], landmarks: frames[analysis.phases[phase]].image! }]),
        ),
      });

      // Pass 1: the base skeleton, drawn here and uploaded as a finished PNG.
      // No attempt image round-trips through the server to get a skeleton on
      // it any more (issue #44) - which is also why the user sees this one
      // with no network round trip at all.
      //
      // Read the paths BACK from pendingStills rather than reusing
      // `localStills`: savePendingStills MOVED those files into Documents, so
      // the temp paths above no longer exist.
      const rendered = await renderPhaseOverlays(
        attemptId,
        readPendingStills(attemptId)?.phases ?? {},
        analysis.side,
        () => null,
      );

      let uploadedCount = 0;
      await Promise.all(
        phases.flatMap((phase) => {
          const localPath = rendered[phase];
          if (!localPath) return [];
          return [
            uploadFile(localPath, stillUploadUrls[phase], 'image/png').then(() => {
              uploadedCount += 1;
              setUploadPct(uploadedCount / phases.length);
            }),
          ];
        }),
      );
```

Import `readPendingStills` alongside `savePendingStills`:

```ts
import { readPendingStills, savePendingStills } from '../lib/pendingStills';
```

- [ ] **Step 2: Update the API client test**

In `app/lib/api.test.ts`, delete any case covering `submitAttempt` and add one for `getStillUploadUrls` hitting `POST /v1/attempts/:id/still-upload-urls`, following the file's existing fetch-mocking style.

- [ ] **Step 3: Run the tests and the typechecker**

Run: `npm test --workspace app && npx tsc --noEmit -p app/tsconfig.json`
Expected: tests PASS. `tsc` clean apart from the two pre-existing failures `STATE.md` records (`attempts.test.ts:13`, `verifyRotationHandling.ts`).

- [ ] **Step 4: Commit**

Stage `app/app/index.tsx`, `app/lib/api.test.ts`.
Message: `feat(app): upload device-rendered stills instead of raw frames`

---

### Task 11: Delete the round trip

**Files:**
- Delete: `workers/src/mocapWorker.ts`, `workers/test/mocapWorker.test.ts`
- Modify: `workers/src/coachWorker.ts`, `workers/test/coachWorker.test.ts`, `workers/package.json`, `supabase-client/src/paths.ts`

**Interfaces:** removes `ATTEMPT_STILLS_BUCKET`, `attemptStillPath`, and `downloadRawStills` from the codebase. Nothing added in Tasks 1–10 imports them.

- [ ] **Step 1: Delete the worker and its test**

```bash
git rm workers/src/mocapWorker.ts workers/test/mocapWorker.test.ts
```

Remove the `mocap-worker` script from `workers/package.json`.

Record the commit `mocapWorker.ts` is recoverable from — `git log --oneline -1 -- workers/src/mocapWorker.ts` before deleting — and put that hash in ADR 0018 (Task 13). `git show <hash>:workers/src/mocapWorker.ts` brings it back.

- [ ] **Step 2: Strip the render pass out of coachWorker**

In `workers/src/coachWorker.ts`:

- Delete the `downloadRawStills` function, `RawStillWait`, `RAW_STILL_WAIT_MS`, `RAW_STILL_POLL_MS`, `TMP_DIR`, `STILLS_WORK_DIR`, and the now-unused `fs`, `path`, `sleep`, `fileURLToPath` imports that only served them (keep whatever `dotenv.config` still needs).
- Delete the `renderKeyFrameStills` import and its call, plus the `ATTEMPT_STILLS_BUCKET`/`attemptStillPath` imports.
- Delete `fs.mkdirSync(TMP_DIR, ...)`, the `downloadPromise` block, `stillPaths` and the whole `finally` block.
- Delete the trailing comment block about why this worker no longer deletes raw stills — ADR 0017's holding pattern is gone, not merely still true.
- Replace the file's top doc comment's second paragraph with:

```ts
// Renders nothing and touches Storage not at all: as of issue #44 the phone
// draws both passes itself and uploads finished PNGs straight to
// `rendered-frames`, so there are no raw stills to download, no race with a
// second reader (ADR 0017, superseded by 0018), and no reason for this
// worker to wait on an upload it no longer depends on.
```

What remains, in order: load the extraction, load the band, `alignAndDiff`, `generateFeedback`, `createAttemptEvaluation`, `updateProcessingStatus(clipId, 'complete')`. The outer try/catch stays exactly as it is — its doc comment's reasoning about `processing_status` getting stuck is unchanged and still load-bearing.

- [ ] **Step 3: Update the worker tests**

In `workers/test/coachWorker.test.ts`, delete the two ADR 0017 cases (never deletes raw stills; a late still is still picked up) and add:

```ts
it('never touches Storage - the phone owns rendering now', async () => {
  await processEvaluateJob(store, { extractionId: 'e1', clipId: 'c1', skill: 'basketball-free-throw' });

  expect(store.downloadObject).not.toHaveBeenCalled();
  expect(store.uploadObject).not.toHaveBeenCalled();
  expect(store.deleteObject).not.toHaveBeenCalled();
});

it('still marks the attempt complete', async () => {
  await processEvaluateJob(store, { extractionId: 'e1', clipId: 'c1', skill: 'basketball-free-throw' });
  expect(store.updateProcessingStatus).toHaveBeenCalledWith('c1', 'complete');
});
```

- [ ] **Step 4: Delete the now-unreachable source kinds**

Their last callers died in Steps 1-2. In `scripts/renderAnnotatedFrame.ts`, delete the `preExtracted` arm
of `StillSource`, leaving:

```ts
/** Where the raw (un-annotated) still comes from. Only `fromVideo` remains:
 * as of issue #44 attempts are rendered on-device, so the one caller that
 * handed this function an already-extracted still (the workers) is gone. */
export type StillSource = { kind: 'fromVideo'; videoPath: string; timestampSeconds: number };
```

`stillPath` is then always this function's own temp file, so both `if (source.kind === 'fromVideo')`
guards can go — keep the random-UUID filename and its comment, which still explains a real reproduced
ENOENT.

In `scripts/renderKeyFrameStills.ts`, delete the `perPhase` arm of `RenderKeyFrameStillsInput['source']`
and the `sourceFor` branch that reads it, leaving only `fromVideo`. In
`scripts/test/renderKeyFrameStills.test.ts:47`, change the `perPhase` case to `fromVideo` —
reference-clip ingestion is the only surviving caller.

- [ ] **Step 5: Delete the bucket from paths.ts**

In `supabase-client/src/paths.ts`, delete `ATTEMPT_STILLS_BUCKET` and `attemptStillPath`, and delete the `attempt-stills/...` block from the module doc comment. In the `rendered-frames` block, append:

```
 *     As of issue #44 the app writes here directly, twice: the base skeleton
 *     right after on-device analysis and the same still re-drawn with a flaw
 *     callout once coaching lands. Segment 2 is still the pose_extractions
 *     id its SELECT policy scopes on - the app only gets these paths as
 *     signed upload URLs api/ minted, so it never builds one itself.
```

- [ ] **Step 6: Run every suite**

Run: `npm test --workspace workers && npm test --workspace supabase-client && npm test --workspace api && npm test --workspace app && npm test --workspace pipeline && npm test --workspace scripts`
Expected: PASS. `workers` drops from 19 to roughly 12 (the mocapWorker file is gone).

- [ ] **Step 7: Commit**

Stage the deletions and modifications above.
Message: `refactor: delete the attempt-stills round trip`

---

### Task 12: Drop the bucket and the queue

**Files:**
- Create: `supabase/migrations/0011_drop_attempt_stills_and_render_queue.sql`

- [ ] **Step 1: Write the migration**

```sql
-- Issue #44 removed the only reason either of these existed: the app now
-- draws its own skeleton overlays and uploads finished PNGs straight to
-- `rendered-frames`, so no raw attempt still is ever uploaded and no worker
-- renders one. See docs/decisions/0018-on-device-overlay-rendering.md, which
-- supersedes 0017's "nobody deletes raw stills" holding pattern - there are
-- no raw stills to not delete.
--
-- 0009 and 0010, which created these, are NOT edited: an applied migration is
-- never touched (CLAUDE.md).

-- Storage objects first: dropping a bucket with contents fails.
delete from storage.objects where bucket_id = 'attempt-stills';

drop policy if exists "read attempt stills for readable clips" on storage.objects;
drop function if exists public.can_read_attempt_still_path(text);

delete from storage.buckets where id = 'attempt-stills';

-- No producer (POST /v1/attempts/:id/submit is gone) and no consumer
-- (mocapWorker.ts is deleted). pgmq.drop_queue removes the queue and its
-- archive table together.
select pgmq.drop_queue('render_stills_jobs');
```

- [ ] **Step 2: Verify it parses before applying**

Run the migration against the Supabase project the same way `0010` was applied (SQL editor, or `psql` with the connection string from `scripts/.env`). Applying migrations is a **`needs-human` step** — do not assume it ran.

- [ ] **Step 3: Confirm nothing still references the dropped names**

Run: `grep -rn "attempt-stills\|attemptStillPath\|ATTEMPT_STILLS_BUCKET\|render_stills_jobs\|mocapWorker" --include=*.ts --include=*.tsx --include=*.sql --include=*.json . | grep -v node_modules | grep -v "supabase/migrations/000" | grep -v docs/`
Expected: no hits outside `docs/` and the historical migrations `0009`/`0010`.

- [ ] **Step 4: Commit**

Stage `supabase/migrations/0011_drop_attempt_stills_and_render_queue.sql`.
Message: `feat(db): drop attempt-stills and render_stills_jobs`

---

### Task 13: Record it

**Files:**
- Create: `docs/decisions/0018-on-device-overlay-rendering.md`
- Modify: `docs/decisions/0017-no-worker-deletes-raw-attempt-stills.md`, `STATE.md`, `SESSION-NOTES.md`, `docs/ARCHITECTURE.md`, `docs/PIPELINE.md`

- [ ] **Step 1: Write ADR 0018**

Follow the existing ADRs' structure. It must state:

- The decision: the phone draws both passes; finished PNGs go straight to `rendered-frames`; no attempt image round-trips through the server.
- Why geometry lives in `pipeline/src/overlay.ts` and both rasterizers are dumb — the parity risk, and that geometry cannot drift by construction.
- The intentional draw-order change (all strokes before all dots), and that it applies to both rasterizers equally.
- Why pass 2's inputs are persisted to `Paths.document`: the reasoning in the spec's D3, specifically that `GET /v1/attempts` never returns `landmarks`, so a lost pass 2 is permanent rather than deferred. This is the part a future reader is least likely to reconstruct.
- The recovery hash for `mocapWorker.ts` from Task 11 Step 1.
- That it supersedes 0017.

- [ ] **Step 2: Mark 0017 superseded**

Add at the top of `docs/decisions/0017-no-worker-deletes-raw-attempt-stills.md`:

```markdown
> **Superseded by [ADR 0018](0018-on-device-overlay-rendering.md).** There are no
> raw attempt stills any more — the phone draws its own overlays and uploads
> finished PNGs, so the two-readers-one-bucket problem this ADR managed has no
> bucket to occur in. Kept for the history of why it was ever needed.
```

- [ ] **Step 3: Rewrite STATE.md**

Rewrite in place, ≤60 lines. It must:

- Move "on-device SKELETON drawing (#44)" out of **Not built yet**.
- Add to **Works today** only what a command actually proved, with that command and its observed output — the test counts per workspace.
- Put the device-unverified half in **Blocked / needs a human**, in these words or closer: *the Swift rasterizer compiles (`swiftc -typecheck`) but has never drawn a pixel on a device; attempt-vs-reference visual parity is UNVERIFIED and is issue #44's one open acceptance criterion.*
- Drop the ADR 0017 bullet and the `#43` line from **In flight**.

- [ ] **Step 4: Prepend a SESSION-NOTES entry**

One entry, newest first, plain language, written for the other human. Cover: the round trip is gone and what that deleted; the shared draw plan and why; the draw-order change they will see in re-rendered stills; that pass 2's inputs are now on disk under `Paths.document/pending-stills/`; and, under **What this means for you**, that a running `mocap-worker` process should be stopped because its queue no longer exists, and that migration `0011` must be applied before the app will work against their project.

- [ ] **Step 5: Update the architecture docs**

In `docs/ARCHITECTURE.md` and `docs/PIPELINE.md` §11, replace descriptions of server-side attempt rendering with the on-device flow. Link ADR 0018 rather than restating it.

- [ ] **Step 6: Run the gates**

Run: `npm test --workspace pipeline && npm run check-state --workspace scripts`
Expected: both PASS. These are the only two gates that exist; CI is disabled.

- [ ] **Step 7: Close #43 and commit**

```bash
gh issue close 43 --comment "Moot as of #44: the attempt-stills bucket this sweep would clean no longer exists — the phone renders its own overlays and uploads finished PNGs straight to rendered-frames. See docs/decisions/0018-on-device-overlay-rendering.md."
```

Stage the docs above.
Message:

```
docs: record on-device overlay rendering (ADR 0018)

Closes #44
```

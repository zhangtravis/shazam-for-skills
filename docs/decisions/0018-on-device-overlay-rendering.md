# 0018. On-device overlay rendering: the phone draws both passes

**Date:** 2026-09-08
**Status:** Superseded by [0022](0022-gpu-server-tracking.md) (2026-11-11): the server extracts clean
stills from the uploaded video and the app draws coaching marks over them as vectors.
**Deciders:** Travis

## Context

ADR 0015 got the attempt video off the wire — the app extracts 4 raw JPEGs on-device and uploads
only those, plus the landmarks JSON. It left one round trip in place: `mocapWorker.ts` and
`coachWorker.ts` each downloaded those raw stills from `attempt-stills` to draw the skeleton
overlay server-side (base pass and flaw-callout pass respectively), and ADR 0017 exists only
because that shared bucket had two independent readers and no owner — `coachWorker` deleting the
stills once destroyed `mocapWorker`'s input in production.

Issue #44 asks the obvious next question: if the app already has the landmarks and the raw JPEGs
on-device, why download anything to draw a skeleton over them? The overlay is pure, deterministic
coordinate math against already-known landmark positions (`docs/PIPELINE.md` §11) — not a model
task, and not a reason to round-trip a still through Supabase at all.

## Decision

**The phone draws both overlay passes and uploads finished PNGs straight to `rendered-frames`.**
No raw attempt still ever leaves the device, and no server-side code renders a pixel for an
attempt any more.

- **Geometry lives in exactly one place: `pipeline/src/overlay.ts`.** `buildOverlayPlan(landmarks,
  side, priorityJoint)` is pure (no filesystem, no canvas, no Node-only import) and emits a
  renderer-agnostic `OverlayPlan` — arrays of strokes, dots, and circles in normalized (0-1)
  coordinates, with line widths and radii in absolute pixels so both rasterizers stroke the same
  thickness at the same resolution.
- **Two rasterizers consume that plan and decide nothing of their own:**
  - `scripts/renderAnnotatedFrame.ts` (node-canvas, on a Mac) — reference clips.
  - `app/modules/pose-extractor/ios/OverlayRenderer.swift` (CoreGraphics, on the phone) —
    attempts.
  A rasterizer that invented its own connection list, visibility rule, or draw order would
  reintroduce exactly the divergence this split exists to prevent. Because geometry has only one
  copy, it **cannot drift by construction** — there is nothing left for the two renderers to
  disagree about.
- **Draw order changed, deliberately, on both rasterizers identically.** The old server-side
  renderer interleaved passes — dim strokes, dim dots, confident strokes, confident dots — so a
  confident stroke could overdraw a dim joint's dot. `OverlayPlan`'s contract is now **all
  strokes, then all dots, then the callout circle**, so a joint dot always sits on top of every
  stroke, confident or not. This is not a visual regression to flag later: it is a rule stated
  once in `overlay.ts`'s own doc comment and followed by construction by both rasterizers, which
  is what keeps a reference still and an attempt still visually identical to each other — the
  parity that actually matters, since `AttemptComparisonCard` puts them side by side.
- **Pass 2's inputs (the four raw JPEGs and the key-frame landmarks) persist to
  `Paths.document/pending-stills/<attemptId>/`** (`app/lib/pendingStills.ts`), so the flaw-callout
  pass survives the app being navigated away from, backgrounded, or killed during the ~15-20s
  coaching window (ADR 0012). `app/components/CalloutRenderer.tsx` owns both triggers — a live
  watch on the just-submitted attempt, and a resume sweep on next launch over whatever a previous
  launch left pending — and is mounted in `app/_layout.tsx` so it outlives every screen, including
  the one that submitted the attempt.
  - **Why on disk, and why this is not a "delete later" convenience:** `GET /v1/attempts`
    deliberately never selects `pose_extractions.landmarks` — 2.73 MB on a real 600-frame row,
    TOASTed, and returning it for every row in a list once timed out the history endpoint (see
    `STATE.md`/`SESSION-NOTES.md`, 2026-09-01). That means the server has no path back to a lost
    pass 2's coordinates. Re-extracting from the still-local attempt video would recover them, but
    at the cost of minutes of on-device MediaPipe inference to redraw one circle. Losing
    `pending-stills`'s contents before the callout has rendered is **permanent data loss, not
    deferred work** — the ~0.8 MB this costs per in-flight attempt is the cheap side of that
    trade, and a future reader tempted to delete this directory as unnecessary caching should read
    this paragraph first.

**Deleted as a consequence**, not as separate cleanup: `workers/src/mocapWorker.ts` and its test,
`coachWorker`'s render pass and its `downloadRawStills` retry loop, `POST
/v1/attempts/:id/submit`, the `render_stills_jobs` queue, the `attempt-stills` bucket, and the
`ATTEMPT_STILLS_BUCKET`/`attemptStillPath` path builders. `mocapWorker.ts` is recoverable from
commit `f7f4229` (`git show f7f4229:workers/src/mocapWorker.ts`) if any of this ever needs
re-deriving.

**Database follow-through**, applied at the same time but tracked separately since they are
needs-human steps, not agent-run ones: migration `0011_drop_attempt_stills_and_render_queue.sql`
drops the `attempt-stills` read policy, `can_read_attempt_still_path`, and the
`render_stills_jobs` queue; `scripts/dropAttemptStillsBucket.ts` removes the bucket itself through
the Storage API (`SupabaseStore.deleteBucketEntirely`), because Supabase Storage's bytes live in
an S3-compatible backend that a raw SQL `DELETE` cannot reach — it would only remove Postgres
metadata and orphan the real files.

**This supersedes [ADR 0017](0017-no-worker-deletes-raw-attempt-stills.md).** ADR 0017 managed a
two-readers-one-bucket standoff between `mocapWorker` and `coachWorker` over `attempt-stills`.
There is no bucket left for that standoff to occur in — nothing uploads a raw attempt still
server-side any more, so the holding pattern ADR 0017 put in place has nothing left to hold.

## Consequences

**Good**

- One copy of the overlay geometry, consumed by two dumb rasterizers, closes the parity-drift risk
  at the root rather than managing it with tests that compare outputs after the fact.
- The two-workers-one-bucket race ADR 0017 was managing is gone structurally, not patched: there
  is no second reader because there is no bucket.
- Removes an entire round trip (upload raw stills → two independent downloads → two renders) from
  every attempt's critical path.

**Bad, and worth being honest about**

- **The Swift rasterizer has never drawn a pixel.** `OverlayRenderer.swift` compiles
  (`swiftc -typecheck` against the iOS Simulator SDK, exit 0) but has not been run on a device or
  in the Simulator. Everything about its correctness beyond typechecking is reasoned, not
  observed.
- **Attempt-vs-reference visual parity on a real screen is unverified.** This is issue #44's one
  open acceptance criterion — the draw-order change and the shared-geometry argument above are
  both design guarantees, not a screenshot comparison.
- **The live 15-20s coaching-window behaviour (backgrounding/foregrounding during polling) is
  unit-verified only.** `CalloutRenderer`'s dispatch logic has full test coverage; an actual
  background→foreground cycle during a real coaching call has not been run.
- Migration `0011` and `scripts/dropAttemptStillsBucket.ts` have not been applied/run against the
  real Supabase project — both are owner steps, not agent-run ones, and the code in this repo
  behaves as if they already have been (no code path references the dropped names any more).
- `pending-stills` now holds real user data (raw stills + landmarks) on-device, in a location nothing
  automatically clears — see the "Why on disk" paragraph above for why that is the deliberate
  trade, not an oversight to fix later.
- **Reference stills already sitting in `rendered-frames` were drawn under the OLD interleaved
  draw order** (dim strokes, dim dots, confident strokes, confident dots) and nothing re-renders
  them automatically, so an existing reference still and a freshly-drawn attempt still will differ
  slightly wherever a dim dot used to sit under a confident stroke. This lands directly on issue
  #44's own open visual-parity criterion. Re-running `scripts/renderExtractionStills.ts` for every
  reference extraction fixes it — a needs-human step, tracked in `STATE.md`'s Blocked section.

## Alternatives considered

**Keep server-side rendering, just skip the raw-still round trip by having the app hand the API
the landmarks it already has for the base pass.** Rejected: this still requires a callout-pass
round trip once feedback lands (the priority joint isn't known until after `generateFeedback`),
so it only halves the problem, and it does nothing to prevent the two rasterizers (server canvas,
some future client renderer) from drifting apart on geometry — the actual failure mode ADR 0017
was managing.

**Give one worker both passes and let it own cleanup**, one of ADR 0017's own considered
alternatives. Still server-side, still a round trip, still two copies of the drawing code (server
canvas today, on-device tomorrow if the app ever needs to show anything before the network
round-trip completes) with no structural guarantee they stay in sync. On-device rendering removes
the round trip AND the drift risk in one move; a single-owner worker would only have removed the
race.

**Do not persist pass 2's inputs; accept that a backgrounded app loses its callout.** Rejected
because the loss is invisible and permanent rather than a visible retry: a phase with no callout
looks identical to a phase the coach legitimately chose not to flag (the same invisibility problem
ADR 0017's context section documents for the old raw-still race), and the server cannot recompute
it later because it never has the landmarks to begin with.

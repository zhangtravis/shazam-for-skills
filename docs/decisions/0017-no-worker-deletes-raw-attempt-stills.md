# 0017. No worker deletes an attempt's raw stills

> **Superseded by [ADR 0018](0018-on-device-overlay-rendering.md).** There are no
> raw attempt stills any more — the phone draws its own overlays and uploads
> finished PNGs, so the two-readers-one-bucket problem this ADR managed has no
> bucket to occur in. Kept for the history of why it was ever needed.

**Date:** 2026-09-05
**Status:** Accepted — superseded by [0018](0018-on-device-overlay-rendering.md); the bucket this
ADR managed no longer exists. Kept as an accurate record of the race it fixed at the time.
**Deciders:** Travis

## Context

An attempt's four raw per-phase JPEGs live in `attempt-stills/<skill>/<clip_id>/<phase>.jpg`. Two
workers read them, from two different queues:

- `mocapWorker` consumes `render_stills_jobs`, enqueued by `POST /v1/attempts/:id/submit` — the
  route the app calls *after* all four uploads resolve.
- `coachWorker` consumes `evaluate_jobs`, enqueued by `POST /v1/attempts/:id/submit-extraction` —
  the route that *returns the upload URLs*. It is queued before the phone has uploaded a byte.

`coachWorker` also deleted all four objects once it marked the attempt `complete`, in
[ADR 0014](0014-attempt-videos-live-on-device-not-in-the-cloud.md)'s spirit: nothing server-side
reads a raw still again once `rendered-frames` holds the rendered versions.

That premise was wrong, because "once" is not a moment either worker can observe. Neither knows
whether the other has run. Measured on clip `0163728f-de76-40db-8606-bf2e9adf0486` from the pgmq
archive tables (`pgmq.a_evaluate_jobs`, `pgmq.a_render_stills_jobs`):

| time (UTC) | event |
|---|---|
| 01:10:37.742 | `evaluate_jobs` enqueued |
| ~01:10:38 | `coachWorker` downloads the raw stills — none exist yet |
| 01:10:39.874 | `render_stills_jobs` enqueued, which proves all four stills had uploaded by now |
| 01:10:40.860 | `coachWorker` finishes and deletes all four |
| 01:10:42.912 | `mocapWorker` runs, finds an empty prefix, renders nothing |

The attempt ended with zero stills. The same clip's ancestors on 2026-09-01 and 2026-09-02
rendered fine for one reason only: `coachWorker` was making a real Claude call and took 11s, so
`mocapWorker` slipped in before the delete. Running with `COACH_STUB=1` cut that to 3s and the
race flipped. **The faster `coachWorker` got, the more reliably it destroyed the other worker's
input** — the worst possible failure gradient, and one no test caught because both workers were
only ever tested alone.

The same enqueue ordering also means `coachWorker`'s own pass-2 flaw-callout render has *never*
had a still to draw on, on any attempt ever processed. That was invisible: a phase with no still
is legitimately skipped, so a total miss looked exactly like a clip with no detected key frames.

## Decision

**No worker deletes raw attempt stills.** The delete loop is gone from `coachWorker`.

**`coachWorker` waits for the stills instead of assuming them.** `downloadRawStills` retries each
phase for up to 30s (polling every 1s) before giving up on it. The wait overlaps the Claude call
rather than adding to it — the download promise is started before `generateFeedback` and awaited
only when rendering needs it — so a normal attempt pays nothing, and the worst case stays well
inside the 60s queue visibility timeout. Giving up degrades to the behaviour that already existed
for a missing phase: skip it, do not fail the attempt.

`mocapWorker` is unchanged and needs no wait: its job is only enqueued once the uploads are done.

Cleanup becomes a sweep that runs when no worker can still be mid-attempt — issue #43. Until it
lands, `attempt-stills` grows by roughly four small JPEGs per attempt.

## Alternatives

- **Move `evaluate_jobs` to `POST /submit`, after the uploads.** Correct ordering, one line. But
  the app only calls `/submit` when every PUT succeeded, so an upload failure would leave the
  attempt in `analyzing` forever with no coaching and no error — trading a stills bug for a stuck
  attempt. Coaching is deliberately decoupled from the stills upload; that stays.
- **Give `mocapWorker` both render passes and the delete.** A genuinely single owner: `coachWorker`
  would enqueue a pass-2 job after persisting the evaluation, and `mocapWorker` would render both
  passes and clean up. This is probably where this ends up if raw-still storage ever matters, but
  it needs a `pass` discriminator on the job, cross-job ordering assumptions that only hold for a
  single consumer, and `mocapWorker` reading `attempt_evaluations`. Too much machinery to buy a
  delete that a scheduled sweep buys for nothing.
- **Delete after a fixed delay.** Same race, further away, and untestable.

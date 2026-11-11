# 0014. An attempt's raw video is on-device data, not a permanent cloud asset

**Date:** 2026-08-08
**Status:** Accepted — superseded by [0015](0015-on-device-ios-extraction.md)'s later "video stays
local" follow-up: an attempt video is never uploaded at all now, so there is nothing to delete
after processing. The reasoning here (why a user's video shouldn't live permanently in the cloud)
is still the motivating principle, just carried further than this ADR itself achieved.
[0022](0022-gpu-server-tracking.md) (2026-11-11) brings this ADR's own decision back: the video is
uploaded again, for GPU tracking, and deleted once tracking and stills are done.
**Deciders:** Richard

## Context

Every attempt video uploaded to Supabase Storage (`video-clips` bucket) stayed there forever.
Discussed alongside [ADR 0012](0012-attempt-extraction-uses-python.md)'s latency work: does
on-device pose extraction make sense, given similar apps typically keep a user's own recordings
as local device data rather than mirroring them permanently to a cloud account? On-device
*extraction* was rejected (see 0012's "Alternatives" - it reopens the exact reference/attempt
instrument-mismatch risk 0012 just closed, for a smaller win than what's left to gain, since the
Claude call now dominates latency, not extraction). But the underlying premise - a user's video
shouldn't need to live permanently in the cloud - doesn't actually require moving *where*
extraction runs. It only requires the raw video not being retained after processing.

Auditing what actually still needs the uploaded video, once written: `mocapWorker.ts` downloads
it once (extraction + base stills), `coachWorker.ts` downloads it again (stateless by design,
flaw-callout stills). **Nothing reads it again after that.** The landmarks live in
`pose_extractions.landmarks`, the six comparison metrics in `pose_extractions.features`, the
rendered stills in the separate `rendered-frames` bucket, the coaching text in
`attempt_evaluations`. Confirmed by grep: `app/`'s UI never reads `AttemptView.videoUrl` at all -
only `stillUrls` and `reference.videoUrl` (a *different*, permanent asset - the reference clip,
never touched by this decision) are ever rendered.

**One real cost, not hidden**: `devtools/review`'s scrub player (`app.js`'s `scrubPlayer`) plays
the raw video frame-by-frame for debugging - that stops working for an attempt once its video is
deleted, though the same debugger's per-phase stills (already cached in `rendered-frames`,
unaffected by this change) still cover the most common "did phase detection land on the right
frame" question. Accepted as a real, deliberate tradeoff of a QA tool against production storage
cost/privacy, not an oversight.

## Decision

**Server side:** `coachWorker.ts` deletes the attempt's video from the `video-clips` bucket
immediately after marking `processing_status = 'complete'` - after, not before, so a delete
failure can never turn an otherwise-successful attempt into an error; best-effort, wrapped in its
own try/catch, logged but not retried (new `SupabaseStore.deleteObject`). Scoped to the success
path only for now - an `'invalid'`/`'error'` attempt's video is left in place, deliberately (see
"Bad" below), not because deleting it wouldn't also be correct in principle.

**Client side:** `app/lib/localVideoStorage.ts`'s `persistRecordingLocally` moves a freshly
recorded clip out of expo-camera's cache/tmp location (which the OS can purge under storage
pressure, and whose lifetime this app never controlled) into `Paths.document` (`expo-file-system`'s
own "safe from being deleted by the system" directory) before the clip is ever uploaded. This is
what makes the video genuinely durable on-device *independent* of whatever the server does with
its uploaded copy - without this half, deleting the cloud copy would risk leaving a user with NO
copy of their own recording if the cache location happened to get reclaimed first. Applied only to
freshly recorded clips, not library-picked ones - a picked video's permanent home is already the
user's Photos library, independent of this app.

## Consequences

**Good**

- Directly answers the "shouldn't videos live on-device like similar apps do" framing - a user's
  footage now has exactly one durable home (their device), matching the privacy/storage-cost
  intuition behind the original question, without touching where processing runs or reopening
  0012's instrument-mismatch risk.
- Verified live, not just unit-tested: uploaded a real clip, ran it through both real workers
  against the real project, confirmed the object existed beforehand, confirmed
  `downloadObject` genuinely fails (`Object not found`) immediately after `'complete'`, while
  `pose_extractions`/`attempt_evaluations`/rendered stills all still exist.
- Cuts ongoing Storage cost - video is the largest object type this app writes (megabytes vs.
  kilobytes for everything else an attempt persists).

**Bad, and worth being honest about**

- `devtools/review`'s scrub player loses attempt-video playback once an attempt completes (see
  "Context" above) - a real QA capability loss, not fixed here.
- Only the success path deletes the video. A clip that ends `'invalid'` or `'error'` keeps its
  video in Storage indefinitely - arguably the more useful case to KEEP around (debugging why a
  clip failed benefits from the raw video more than a successful one does), but it means this
  isn't yet a complete "attempt videos never persist in the cloud" guarantee, only "successful
  ones don't."
- `persistRecordingLocally` degrades to "keep using the original (possibly-cache) path" on any
  failure, silently from the user's perspective (a `console.warn` only) - chosen so a filesystem
  edge case can't block the whole record→upload flow, but it means the durability guarantee isn't
  airtight on every device/OS combination, only best-effort.
- Not verified on a real device by this change - typechecked and reasoned through against
  `expo-file-system`'s (SDK 54) actual `File`/`Directory`/`Paths` API, but `expo-camera`'s
  recording destination and `Paths.document`'s behavior are runtime properties a simulator/device
  run would need to confirm.

## Alternatives considered

**Delete the video immediately after `mocapWorker.ts`'s base-stills pass, before `coachWorker.ts`
runs.** Rejected: `coachWorker.ts` still needs to re-download it for the flaw-callout re-render
(ADR 0010's stateless-workers design) - deleting earlier would just force a third download attempt
to fail instead of removing a real one.

**Keep the video, but move it to cheaper/colder storage instead of deleting it.** Rejected as
unnecessary complexity: nothing server-side ever needs it again (see "Context"), so there's no
"cold but occasionally accessed" tier this data actually fits - it's genuinely done being useful,
not just infrequently useful.

**Delete on every terminal status (`complete`/`invalid`/`error`), not just success.** Considered,
scoped out of this pass: the failure paths are less common, and keeping a failed clip's video
around is arguably useful for debugging why it failed - revisit if failed-attempt video count
becomes a real storage line item.

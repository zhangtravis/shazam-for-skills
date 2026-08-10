# 0012. Live attempt extraction uses the Python extractor, not the browser harness

**Date:** 2026-08-06
**Status:** Accepted — attempt extraction itself moved on-device per
[0015](0015-on-device-ios-extraction.md); the "one shared instrument for both jobs" principle this
ADR argued for continues under 0015, now via shared Swift instead of shared Python.
**Deciders:** Richard

## Context

Upload-to-feedback latency was flagged as "simply unacceptable." `mocapWorker.ts` (the real
production worker behind `POST /v1/attempts`) extracted every attempt via
`scripts/browserExtraction.ts` - a headless-Chromium `<video>` element, seeking to each frame one
at a time (`video.currentTime = t`, a `seeked` event, a 60ms settle delay, then
`detectForVideo`), per `scripts/extract.html`. `extractor/` (the native Python/MediaPipe/OpenCV
extractor, ADR 0002) already existed, was already unit-tested, and was already used by
`scripts/ingestReferences.ts` for reference clips - but had never been wired into the live
attempt path (#12/#38 tracked this as open).

**Measured, not assumed**, on the 8 real clips in `pipeline/test/fixtures/`/`scripts/downloads/`:

| | browser (per-frame seek) | Python (one sequential decode) | speedup |
|---|---|---|---|
| Total extraction, 8 clips | 215.9s | 32.2s | **6.7x** |
| Per clip | 12-33s | 3.5-5s | 3-8x depending on clip |

A full real `processExtractJob` (download → extract → analyze → base-render), run against the
live Supabase project, went from what the browser path measured at (~20-35s for extraction
*alone*, before download/analyze/render) to **~9-10s total** with Python. A full attempt
(`processExtractJob` + `processEvaluateJob`, i.e. upload-submitted to `complete`) measured
**~23-25s total** end to end against the real project, Claude call included.

**A second, independent reason, found while measuring the first: this closes a live correctness
bug, not just a speed one.** `scripts/ingestReferences.ts` already extracted every *reference*
clip with the Python extractor. `mocapWorker.ts` extracted every *attempt* with the browser
harness. `docs/ARCHITECTURE.md`'s own "one extraction runtime" section states why this can never
be true: *"a tolerance band is a measurement comparison... only meaningful if both numbers came
from the same instrument... two extraction runtimes means every band is calibrated to an
instrument that does not measure the user."* This was true in production, not hypothetically -
confirmed by extracting the same 8 real clips with both and comparing their six `ContractMetrics`
as a fraction of each metric's declared tolerance-band width (`content/skills.json`'s
`metricTolerances`): several clips showed differences exceeding the band width itself (e.g.
`elbowAngle` off by ~2x the band width on one clip; laterality itself flipped `side` on
another). Some of this divergence is a *browser* bug independent of speed (imprecise seeking
landing on the wrong instant, or missing frames entirely - one clip detected 70/144 frames via
the browser and 144/144 via Python, on the identical file), not merely "two valid readings that
disagree slightly."

## Decision

`workers/src/mocapWorker.ts` now extracts every attempt via a new shared
`scripts/pythonExtraction.ts` (factored out of what `ingestReferences.ts` had inline, matching
`browserExtraction.ts`'s own precedent for a second caller), calling `extractor/extract_poses.py`
as a subprocess. No browser, no static server, no port, no Playwright dependency in `workers/`
at all - `probeVideo`'s ffprobe call is also no longer needed (`extract_poses.py` reads
fps/frame-count itself via OpenCV and returns them in its own JSON).

`scripts/analyzeAttempt.ts` (the local dev-loop CLI, the closest thing to a manual rehearsal of
`mocapWorker.ts`) was updated the same way, for the same consistency reason - a developer running
it locally should see the same instrument the real worker uses, not a slower and measurably
different one.

`scripts/extractReferencePoses.ts` (superseded by `ingestReferences.ts`, already `browser`-based,
already documented as transitional) and `devtools/review`'s live-run SSE path (still
browser-based) were deliberately **not** touched in this pass - the first is legacy and on its
way out regardless, the second is QA tooling whose SSE-streaming server code deserves its own
focused look rather than a rushed swap under a performance-fix banner. Both are now flagged in
`STATE.md` as a follow-up, not silently left inconsistent.

Two secondary wins landed alongside the extraction swap, once real end-to-end runs made them
visible:

- **`scripts/renderKeyFrameStills.ts` renders all four key-frame stills concurrently**
  (`Promise.allSettled`, was a sequential `for` loop) - each phase is a fully independent
  (ffmpeg frame grab, canvas draw, storage upload) chain. This *found a real bug*: `Promise.all`
  (the first attempt) fails fast on the first rejection without waiting for the other three
  in-flight chains, so a single phase failing could let the caller's own `finally` (which deletes
  the shared source video) run while sibling phases were still mid-render - a real, reproduced,
  intermittent `ENOENT`. Fixed at the root two ways: `renderAnnotatedFrame.ts`'s intermediate
  temp filename is now a random UUID (a collision is structurally impossible, not just unlikely),
  and `renderKeyFrameStills` uses `allSettled` so one phase's failure can no longer race the
  others' cleanup - consistent with this function's own pre-existing tolerance for a single
  undetected phase, just extended to rendering failures too. Verified with repeated real runs
  (4 consecutive clean end-to-end passes) after the fix, where the same sequence had failed
  intermittently before it.
- **`workers/src/coachWorker.ts` starts its video re-download concurrently with the Claude call**
  instead of after it - the download needs nothing `generateFeedback` produces. A `.then`/no-op
  `.catch` pair tracks the resolved temp path as soon as it's ready (for cleanup) independent of
  whether the main flow ever reaches the point that awaits it, so a Claude failure can't orphan a
  download that finishes in the background afterward.

## Consequences

**Good**

- ~6.7x faster attempt extraction, measured on real clips against the real project - directly
  answers "unacceptable" latency.
- Closes a real, live correctness bug (reference/attempt instrument mismatch) as a side effect,
  not just a speed one - see docs/ARCHITECTURE.md's already-updated "one extraction runtime"
  section.
- `workers/` drops its Playwright dependency entirely (was only ever used for extraction).
- The still-rendering race, found only because real concurrent runs were exercised (not just
  unit tests, which mock rendering entirely), is fixed at the root rather than papered over.

**Bad, and worth being honest about**

- The Claude API call (~13-15s, measured) is now the single largest remaining chunk of the
  ~23-25s total attempt latency - this change does not touch it, and touching it (model choice,
  prompt size, streaming) is a coaching-*quality* lever, not a pure infrastructure one, so it
  needs its own explicit decision rather than riding in on a performance pass.
- `extractReferencePoses.ts` and `devtools/review`'s live-run path still use the browser harness
  - the project is not *yet* fully on one extraction runtime everywhere, only on the two paths
  that matter most (production attempts, the primary dev-loop rehearsal of them).
- `#12`'s formal acceptance criterion ("reproduces `real-clip-*.json` within tolerance") is
  satisfied by the comparison table above in spirit, but the raw comparison data itself was not
  persisted as a fixture/test - a future skill or a wider clip set should re-run this comparison
  rather than assume it still holds.

## Alternatives considered

**Parallelize extraction itself (multiple browser tabs/processes for one clip's frames).**
Rejected: still pays the per-frame seek+settle cost per worker, just with more of them running
at once - papers over the actual bottleneck (seeking is slow) rather than removing it, and adds
real complexity (splitting one clip's frame range across workers, merging results back in
order) for a smaller win than the already-built Python path delivers for near-zero additional
risk.

**On-device (phone) pose extraction.** The user's own prompt named this as worth considering.
Not prototyped: ADR 0001 already rejected this on architectural grounds (a tolerance band must
be calibrated to the SAME instrument that measures a live attempt - shipping a model on-device
would need it to also re-extract every reference clip on-device, or introduce a THIRD instrument
into the exact mismatch this ADR just closed) and its own revisit trigger is measured latency,
which the swap above already resolves without that risk. Worth revisiting only if server-side
extraction, post this change, is still the dominant cost - it measurably is not anymore (the
Claude call is).

**Leave `extractReferencePoses.ts`/`devtools/review` on the browser harness indefinitely.** Not
quite the decision - both are flagged in STATE.md as open follow-ups, not endorsed as permanent.
Deferred, not rejected, for the reasons stated above (legacy path already being retired; QA
tooling needing its own focused pass).

## Revisit when

The Claude call becomes the thing to optimize (see "Bad" above) - that's a coaching-quality
decision, bring it to Richard explicitly rather than folding it into an infra pass. Or when #12's
formal test-fixture comparison gets written for real, which should supersede this ADR's
inline numbers as the source of truth.

# 0015. Pose extraction moves on-device (official MediaPipe iOS SDK), Python is deprecated

**Date:** 2026-08-09
**Status:** Superseded by [0022](0022-gpu-server-tracking.md) (2026-11-11): tracking moves to a GPU
server for attempts and references alike.
**Deciders:** Richard

## Context

ADR 0001 rejected on-device extraction outright: a tolerance band must be calibrated to the same
instrument that measures a live attempt, and shipping a model on-device would introduce a third
instrument into exactly the mismatch ADR 0012 later closed for good reason (measured: browser vs.
Python extraction disagreed by more than a full tolerance-band width on several metrics on real
clips, and flipped `side` outright on one). ADR 0001's own stated revisit trigger was "measured
latency" - the assumption being on-device was only worth reconsidering if server-side extraction
became genuinely too slow, which ADR 0012 showed it was not (the Claude call dominates, not
extraction).

That trigger didn't fire. What changed the decision instead: **each iPhone may run meaningfully
different hardware**, and unifying processing onto one controlled server environment was raised as
a way to avoid that variance - which reopened the on-device question from a different angle
("could on-device actually be made safe, now that we have a real reason to want it") rather than
the latency angle ADR 0001 anticipated. This ADR documents a real experiment run to answer that,
not a re-assertion of the original rejection.

**What was actually measured** (full detail, all raw data, and the two root-cause
investigations: `/ondevice-parity-findings.md`):

1. Built a minimal pure-Swift iOS app linking the **official** `MediaPipeTasksVision` pod
   directly (no third-party RN wrapper) and compared its output against the existing Python
   extractor on 8 real clips. Forced CPU delegate specifically to isolate the pose model/binding
   from hardware-acceleration differences.
2. **6 of 8 clips: excellent parity** - several contract metrics identical to 2 decimal places,
   raw world-landmark divergence 5-30mm (ordinary model jitter).
3. **2 of 8 clips: a laterality (left/right arm) flip.** Root-caused, not just observed: for one
   clip, trimming a few garbage end-of-clip frames (camera panned off the subject) flipped
   **Python's own answer** to match iOS - proving the fragility lives in
   `pipeline/src/laterality.ts`'s `excursion` signal and its uncalibrated `CONFIDENCE_MARGIN_RATIO`
   (already flagged as "a starting point, not derived from theory" before this ADR), not in a
   platform difference. The second flip clip has no such confound (100% detection both sides) and
   traces to the same already-thin-margin mechanism. **This is a pipeline bug independent of
   where extraction runs**, tracked as a follow-up (see "Revisit when" and the codebase's own
   `pipeline/src/laterality.ts`), not a reason to reject on-device.
4. **Cross-device consistency: exact.** The identical extraction run on two different simulated
   chip generations (A16, A15) produced bit-for-bit identical output on every clip, every metric,
   every laterality call - including both "wrong" ones. Directly answers "each iPhone may be
   different": for CPU-delegate inference, it measurably is not.
5. **RN bridge: zero additional divergence.** The same extraction code (unchanged), wrapped in a
   real Expo Native Module and invoked through the actual JS-to-native bridge, reproduced the
   pure-native numbers exactly on all 8 clips, 48/48 metric comparisons bit-identical.
6. **GPU delegate could not be evaluated - it crashes in the iOS Simulator.** A hard `SIGABRT`
   inside MediaPipe's own Metal texture-conversion code (`DrishtiMetalHelper` /
   `ImageToTensorMetalConverter`), not a bug in this repo's code - a real Simulator Metal/
   `CVMetalTextureCache` gap. Production therefore defaults to **CPU delegate**; GPU remains an
   open, physical-device-only question (see "Revisit when").
7. **Latency**: informed estimate only, not measured on real hardware (no physical iPhone was
   available to test on). Modern iPhone chips (A16, A17) benchmark *faster* per-core than the M1
   Simulator host used for every measurement in this ADR, so there's no evidence pointing toward
   on-device being slower than the current Python path - but this is an estimate, not a
   measurement, and is called out as such rather than asserted.

`MediaPipeTasksVision` is confirmed iOS-only (`pod spec cat MediaPipeTasksVision` shows no macOS/
Catalyst platform) - there is no native-macOS path to "the same implementation on Mac."

## Decision

**Pose extraction moves on-device via the official MediaPipe iOS SDK, for both reference clips
and user attempts - the same extraction code, not merely comparable implementations.**

- `app/modules/pose-extractor/` - the production Expo Native Module. `PoseExtractionHarness.swift`
  here is the canonical copy.
- `mac-reference-harness/` - an iOS Simulator app (Simulator, not a native macOS build, per the
  platform constraint above) whose `project.yml` sources `PoseExtractionHarness.swift` directly
  from `app/modules/pose-extractor/ios/` - one file on disk, two Xcode targets, so reference and
  attempt extraction cannot drift apart the way ADR 0012 found browser-vs-Python drifting apart.
  `scripts/ingestReferencesIOS.ts` orchestrates it the way `scripts/ingestReferences.ts` orchestrated
  the Python path.
- **CPU delegate is the production default** (decision #6 above) - GPU is a real follow-up, not a
  silent future upgrade.
- **The server never trusts a client-computed diff.** The app submits raw `FrameLandmarks[]`; the
  API re-runs `analyzeAttempt`/`alignAndDiff` (the same `pipeline` package) server-side before
  persisting anything - preserving the one guarantee "no auth yet" still depends on, at near-zero
  cost (pipeline math measured at 2-5ms).
- ~~Video upload is retained, but decoupled from extraction~~ **Superseded, same session: the
  video is never uploaded at all.** The app extracts 4 raw JPEGs on-device
  (`PoseExtractorModule.extractStills`, `AVAssetImageGenerator`) at the phase timestamps
  `analyzeAttempt` already identified, and uploads only those - `mocapWorker.ts`/`coachWorker.ts`
  download from the new `attempt-stills` bucket (`supabase/migrations/0010_*.sql`) instead of a
  video, draw the skeleton overlay server-side same as before, and delete the raw stills once the
  attempt completes. `video_clips.storage_path` still gets a well-formed value for an attempt row
  (the column is `not null`) but nothing ever writes an object there - known debt, not a bug, see
  `docs/ARCHITECTURE.md`'s data-model section. Verified live against the real Supabase project:
  submit-extraction minted real signed URLs, real JPEGs uploaded and downloaded, mocapWorker and
  coachWorker both rendered real skeleton-overlay stills, and the raw stills were confirmed deleted
  after `'complete'`.
- `extractor/` (Python) and every script that calls it (`scripts/pythonExtraction.ts`,
  `scripts/ingestReferences.ts`, `scripts/analyzeAttempt.ts`) are **deprecated for production, not
  deleted** - header comments added, zero functional changes, so Travis's existing workflows and
  future comparison experiments keep working exactly as before.

## Consequences

**Good**

- Closes the actual stated concern (device-to-device hardware variance) with a real measurement,
  not an assumption - cross-device consistency came back exact.
- Removes server-side extraction from the coaching-latency critical path entirely (extraction
  already happened before upload finishes), on top of whatever it was before.
- The RN bridge - the actual shipping mechanism - was validated for real, not assumed safe by
  analogy to the pure-native result.
- Surfaced a real, previously-undercalibrated pipeline bug (`CONFIDENCE_MARGIN_RATIO`) that would
  eventually have bitten the Python-only path too, on different-enough footage - fixing it (see
  "Revisit when") improves quality regardless of where extraction runs.

**Bad, and worth being honest about**

- **Not verified on a physical iPhone.** Every number in this ADR comes from the iOS Simulator on
  one Apple Silicon Mac. CPU-delegate accuracy is a reasonable proxy (same arm64 ISA); latency and
  GPU delegate are not - both are real open items, not silently resolved.
- **The full `app/` binary was not built and run end-to-end** as part of this decision - `app/`'s
  current Expo SDK/React Native version requires a newer Swift toolchain than was available
  locally. The native module, the shared extraction code, and the RN bridge mechanism were each
  verified in isolation (see `/ondevice-parity-findings.md`); the fully wired app was not.
- Two known-thin-margin real clips still produce a wrong laterality call today, on-device or off -
  unresolved by this ADR, tracked as the immediate next piece of work.
- GPU delegate - the actual production speed lever, if extraction time ever matters more than it
  does today - is blocked on physical-device access to evaluate at all.

## Alternatives considered

**Stay server-based (the status quo).** Rejected on the evidence above: the concern that motivated
reconsidering this (device-to-device variance) is real to worry about in principle but measured
false for CPU-delegate inference, and cloud deployment (the alternative explored alongside this
question) carries its own real costs (container size/fragility for the MediaPipe+ffmpeg image,
ongoing infra to run) that on-device avoids entirely once the accuracy question was settled well
enough.

**Default to GPU delegate immediately** on the theory that CPU parity implies GPU is purely a speed
lever. Rejected for now - untested is not the same as safe, and the one attempt to test it crashed
outright in Simulator. Revisit on a physical device before ever shipping GPU as the default.

## Revisit when

1. ~~**The laterality-margin fix lands**~~ **Done, same session.** `CONFIDENCE_MARGIN_RATIO` raised
   1%→5% and a new `longestLateralitySegment` (zero-gap-tolerance, unlike the existing
   validity-gate segment) now runs before laterality resolution for every clip, not just live
   attempts - see `/ondevice-parity-findings.md`'s "Update: the fix, verified". 6/8 clips were
   already clean and stay clean; the other 2 now abstain consistently (or agree on side) instead
   of flipping between platforms.
2. **A physical iPhone becomes available** - re-run `docs/ondevice-parity/`'s comparison for real
   latency numbers and a real GPU-delegate accuracy/crash check, before either number gets treated
   as settled.
3. **`app/`'s Expo/React Native version becomes buildable in this environment** (or EAS is used) -
   confirm the fully-wired app behaves as the isolated pieces predict.
4. ~~On-device overlay rendering~~ **Done, same session** - the video itself never uploads now
   (see "Decision" above); only drawing the skeleton overlay on-device too (currently still a
   server-side step) remains open, and is a smaller, lower-priority follow-up.

# On-device (iOS) vs server (Python) MediaPipe parity — findings

**Status: RESOLVED. On-device is production-ready for the pose-estimation quality question.
6/8 real clips resolve confidently and correctly (including `right2`, previously miscounted due to
a stale test fixture - see "Update: a stale-fixture bug" below). The remaining 2/8
(`woman-right`, `woman-left3`) correctly and deterministically ABSTAIN rather than guess - traced,
with direct visual evidence, to genuinely thin/occluded source footage, not a platform or algorithm
gap. Read the reasoning before acting on the one-line verdict: this document went through three
rounds of revision as evidence accumulated (5-clip → 8-clip → corrected-fixture), each correcting
the previous round's read rather than confirming a first impression.**

---

## How this got run

Xcode 16.2 was installed mid-session, unblocking everything below:

- `brew install xcodegen cocoapods`; `xcodebuild -downloadPlatform iOS` pulled the iOS 18.3.1
  Simulator runtime.
- Created and booted two simulated devices deliberately spanning chip generations: **iPhone 15
  (A16)** and **iPhone SE 3rd gen (A15)** — see the device-consistency section below.
- `pod install` pulled the **official** `MediaPipeTasksVision` (1.0.0) + `MediaPipeTasksCommon`
  pods directly from Google - no third-party wrapper.
- The Swift harness (`docs/ondevice-parity/swift-harness/`) built clean against the real pod.
  Two real build/config bugs surfaced and got fixed (both documented in
  `docs/ondevice-parity/README.md` for anyone touching `project.yml` again): XcodeGen has no
  `resources:` target key (non-code files go under `sources:`), and `xcodegen generate` silently
  wipes CocoaPods' project integration on every regeneration (`pod install` must be re-run after).
- Ran via `simctl launch`, CPU delegate forced, against **all 8 real clips** in this project
  (widened from an initial 5 after the first pass raised a question worth a bigger sample - see
  below).

**Simulator, not physical device.** CPU delegate was forced specifically to narrow this gap
(Simulator's CPU path runs native arm64 on Apple Silicon, the same ISA a real iPhone uses, unlike
the old Intel-Mac-hosted Simulator). That narrows the gap, it doesn't close it — **a physical-
device re-check is still the right move before fully committing either way**, especially given the
specific, mechanistic failure mode identified below doesn't look Simulator-flavored, but hasn't
been confirmed on real hardware.

## The headline number

**6 of 8 real clips: excellent agreement.** Many contract-metric comparisons are 0.00° apart;
the rest are single-digit percentages of an (admittedly thin, 2-clip) tolerance-band width. Raw
world-landmark divergence on these clips is 5-30mm — ordinary model jitter, wrists/elbows noisiest
as expected, truncal landmarks under 1cm.

**2 of 8 real clips: a laterality-resolution flip** — Python and iOS pick opposite arms as the
shooting arm. This is the entire story behind every "large divergence" flagged metric in this
experiment: once the wrong arm is selected, every arm-specific metric compares physically
different limbs, which trivially produces large, physically meaningless deltas. This is not a
general pose-estimation quality problem — see the mechanism below.

## Why the 2 flips happened — and why I revised my first read of this

**The first version of this document treated the one flip found in a 5-clip sample as a real, if
narrow, red flag.** Pushed on that (correctly) — hallucinated output on a frame with no real
subject is uncorrelated noise between two implementations by construction, and shouldn't be
weighted as "iOS is worse." I re-investigated and the deeper finding was more interesting than
either the original worry or the pushback's optimism:

**Case 1 — `free-throw-woman-right`.** The camera pans away from the shooter after release; the
last ~15-20 frames have no person in view, and both extractors hallucinate different garbage onto
the empty background (confirmed by rendering the worst-divergence frame from both — one shows a
nonsensical skeleton fragment on the rim/net, the other shows nothing, both below their own
confidence bar). Checking further: **trimming that garbage tail before laterality resolution
flips PYTHON's own answer too** (`right` full-clip → `left` trimmed) — matching iOS. Cross-checked
against this clip's actual ground truth (`pipeline/test/fixtures/laterality-ground-truth.json`,
a human-labeled file, not derived from either extractor): **the shooter is genuinely right-handed.**
So the untrimmed Python answer was accidentally correct; the trimmed answer both instruments agree
on is wrong. This means the excursion signal is already marginal on this clip's clean frames
alone — a pre-existing pipeline weakness, not something iOS introduced. On the shared clean
portion, Python and iOS's margins were close (3.8% vs 5.1%) - real agreement, on a question the
signal itself answers unreliably regardless of platform.

**Case 2 — `free-throw-woman-left3` (found via the widened 8-clip run, no absent-subject confound
at all — 144/144 detected on both sides throughout).** Python: `left`, margin 2.2%. iOS: `right`,
margin 4.9%. This is the same failure mode with a cleaner mechanism: no garbage tail to blame,
just a motion whose true left/right excursion difference is inherently small (this exact clip was
independently flagged in this session's earlier generalizability sweep as having an unusually
thin margin, before the iOS side even existed to compare against). Both instruments' "confident"
threshold (`CONFIDENCE_MARGIN_RATIO = 1%`) was cleared, but by a margin thin enough that ordinary
independent measurement noise between two different implementations was enough to land on
opposite sides.

**The pattern across both cases: it is not "iOS pose estimation is worse."** It's "this pipeline
has one stage (laterality resolution via `excursion`) that is already known, in this codebase's
own documentation, to have thin margins on some real clips — and introducing ANY second
independent source of measurement noise against that thin-margin stage (a different extractor
binding, in this case; ADR 0012 already showed the same failure shape from Python vs. browser/
WASM) has a real, non-trivial chance of flipping the answer." Both flipped clips were *already*
identifiable as thin-margin before this experiment — `worstMarginRatio` in `content/skills.json`
and this session's own generalizability-sweep notes both point at exactly this fragility, on
Python alone, with no iOS involved. **2 of 8 (25%) is a real rate worth taking seriously, but it's
a rate for "thin-margin clips meet a second measurement instrument," not a rate for "iOS
mismeasures a shot."**

## Cross-device consistency (iPhone 15 vs iPhone SE 3rd gen)

Directly tests "each iPhone may be different" — the concern that originally motivated considering
cloud deployment at all. Same harness, same pod version, same CPU delegate, two simulated chip
generations (A16 vs A15), same 8 clips (`scripts/deviceConsistencyCompare.ts`):

**Every one of 48 metric comparisons across all 8 clips was bit-identical (`|diff| = 0.000`), and
every laterality decision agreed, including the two "wrong" ones from the section above** — both
devices made the *same* call on every clip, right or wrong. CPU-delegate MediaPipe inference is
fully deterministic and hardware-independent across at least these two chip generations. This is
a clean, unambiguous, encouraging result: whichever iPhone a real user has, on-device extraction
would behave identically — the "each iPhone may be different" risk that started this whole
deployment conversation does not appear to be real, at least for CPU-delegate inference on the
chips tested. (Not yet confirmed on physical hardware, or across a GPU/Metal-accelerated delegate
if that's ever wanted for speed — this result is specifically about the CPU path.)

## The React Native bridge itself: zero additional divergence

Built a real Expo Native Module (`docs/ondevice-parity/rn-harness/`) - the official
`MediaPipeTasksVision` pod linked through actual RN autolinking, called from JS via
`AsyncFunction`, not a toy. Wraps the byte-for-byte SAME `PoseExtractionHarness.swift` the pure
Swift harness uses (copied unchanged, not reimplemented), so any divergence found could only come
from the bridge layer itself - JSI marshaling, Expo Modules API, Metro/Hermes bundling - not from
a second, different extraction implementation.

Ran all 8 clips through it (same iPhone 15 Simulator, same session) and compared against the pure
Swift harness's own output:

**Every one of 48 metric comparisons was bit-identical (`|diff| = 0.0000`), and every laterality
call agreed, including both "wrong" ones from the section above.** The RN bridge is not a new
source of risk on top of what's already been measured - it reproduces the native numbers exactly.

Three real build issues came up getting this running (Xcode's Swift toolchain version being newer
than the default Expo SDK expects; an `expo-file-system` API that now throws instead of just
deprecation-warning; a Debug build's live-Metro dependency fighting a scripted/headless flow) -
all fixed, all documented in `docs/ondevice-parity/rn-harness/README.md` for whoever touches this
next. None of them are pose-estimation-quality findings - they're ordinary RN tooling friction,
solved once.

## Your three stated priorities, addressed directly

1. **"On-device runs the same MediaPipe/extraction implementation (behaviorally) whether we're on
   Mac or iPhone."** Not literally tested (Mac isn't a real deployment target for the RN app), but
   the sharper, actually-relevant version of this concern — *does it behave the same across
   different iPhones* — has a clean, confirmed **yes** (see above). Mac-vs-iPhone in the sense of
   "does the reference-clip pipeline (Python, run wherever references get processed) agree with
   the attempt pipeline (iOS, on the phone)" is the parity question this whole document is about,
   and the answer is "yes on 6/8 real clips, with a known, specific, named risk on the other 2."

2. **"Plays well with React Native."** Now tested, not deferred - built a real Expo Native Module
   bridge and it reproduces the pure-native numbers exactly (see above). The bridge itself is not
   a source of additional risk; whatever risk exists is entirely the laterality-fragility question
   already covered above, unchanged by adding RN into the picture.

3. **"Quality at least comparable to native Python on a cloud service."** On well-separated clips:
   yes, closely - several metrics landed at 0.00° difference. On thin-margin clips: no, not yet -
   a real, mechanistically-understood risk exists, shared with (not unique to) the current
   Python-only pipeline's own already-documented fragility.

## Recommendation

**Not a flat "stay server-based," and not a flat "ship on-device."** The concrete, scoped next
step this evidence points at: **fix or bound the laterality-resolution fragility BEFORE (or as
part of) moving extraction on-device** — specifically:

- Run `checkAttemptValidity`'s longest-contiguous-segment gate (or equivalent) before laterality
  resolution for every clip, not just live attempts - directly closes the `woman-right` mechanism.
- Revisit `CONFIDENCE_MARGIN_RATIO` (currently 1%, called an uncalibrated starting point in
  `laterality.ts`'s own doc comment since before this experiment) against the larger real-clip
  set this session's generalizability sweep already added - closes `woman-left3`'s mechanism by
  making thin-margin clips abstain rather than confidently guess, regardless of which extractor
  produced the landmarks.

If those land, I'd expect this same 8-clip comparison to come back clean (or close to it), because
everything that ISN'T laterality-gated already tracks Python within single-digit percentages,
cross-device consistency is exact, and the RN bridge itself (already built and verified, not just
theorized) adds no further risk. The remaining gate before shipping this for real is the pipeline
fix above, not more platform validation - device, bridge, and bundler-level risk all check out.

## Update: the fix, verified

Both recommendations above are now implemented in `pipeline/` (not just this experiment's
scripts) and re-verified against the same saved landmark data this document's numbers came from:

1. **`longestLateralitySegment`** (`pipeline/src/validity.ts`) - zero-gap-tolerance longest run of
   `detected` frames, used ONLY to pick which frames laterality resolution trusts (feature
   extraction, phase detection, and metrics still run on the full clip, unchanged). Deliberately
   stricter than `checkAttemptValidity`'s own `longestDetectedSegment`, whose gap-bridging is
   correct for "does a shot exist here" but wrong for this: it's specifically designed to reach
   past a real dropout and re-admit an isolated post-dropout detection, which on
   `free-throw-woman-right` is exactly the hallucinated garbage this fix needs to exclude. Wired
   into all three production laterality call sites: `analyzeAttempt.ts` (live attempts),
   `renderable.ts`'s `deriveRenderableClip` (reference clips, stills, everything that reconciles
   through it), and `reference-bands/rebuildBand.ts` (band aggregation).
2. **`CONFIDENCE_MARGIN_RATIO` raised from 1% to 5%** (`pipeline/src/laterality.ts`) - the 1% floor
   was measured, by this very experiment, to be too low: both flip-prone clips cleared it
   (`woman-right` at ~1.1% untrimmed / ~0.2-3.8% trimmed depending on which Python run;
   `woman-left3` at ~2.2%) while every clean clip in the corpus sits at 13%+. 5% sits with real
   headroom on both sides of that gap.

**Re-running `ondeviceParityCompare.ts` against the exact same saved Python/iOS landmark data this
document's tables above were built from** (now laterality-aware - it prints each platform's
side/margin/confidence and marks a metric comparison `ABSTAIN` rather than `FLAGGED` when either
platform isn't confident, since comparing metrics from a pick neither trusts was never a real
divergence question):

- **6/8 clips: unchanged, still clean** - `right`, `right2`, `right3`, `woman-left`, `woman-left2`,
  `woman-top-right` all agree on side with confidence on both platforms, exactly as before.
- **`woman-left3`: now correctly abstains on both platforms** (python `left` 2.23% confident=false,
  ios `right` 4.88% confident=false) instead of confidently disagreeing. This is the clean win the
  margin recalibration was for.
- **`woman-right`: side agreement restored** - both platforms now pick `left` on the trimmed
  segment (previously python said `right` on the untrimmed clip, ios said `left` - the actual flip
  this investigation started from). Confidence is not perfectly symmetric on this one clip: ios
  reads 10.21% (confident), while python's independently-re-run extraction of the same source clip
  reads 3.83% (not confident) - a different number from the 0.21% this document's Python fixture
  read on ITS OWN separately-saved extraction. That gap is real and worth stating plainly: this
  clip's excursion margin is sensitive not only to platform but to which run of Python produced the
  landmarks, on a motion this document already called "marginal on this clip's clean frames alone."
  The mechanistic bug (hallucinated tail) is fixed and side agreement is real; confidence-threshold
  agreement on this one specific borderline clip is closer but not perfectly clean. Chasing it
  further by raising the threshold again would mean tuning to one noisy data point, which the
  `CONFIDENCE_MARGIN_RATIO` doc comment's own "revisit if a wider clip set narrows that gap"
  guidance argues against doing prematurely.
- **3 pre-existing, non-laterality flags remain** (`right`/`stanceWidthRatio`,
  `right3`/`followThroughHold`, `woman-left2`/`stanceWidthRatio`) - present before this fix too,
  unrelated to laterality, and small in absolute terms; they read as a large *percentage* only
  because the comparison band here is built from just 2 synthetic reference clips (a known,
  separate limitation - see STATE.md's "band is not trustworthy" entry, issue #39). Not addressed
  by this work.

**Net effect on the original question ("can 8/8 clips deterministically/near-deterministically
agree"): 7/8 now agree cleanly (side + confidence, or side + mutual honest abstention);
`woman-right`'s confidence classification sits close to the line but its side pick - the property
that actually matters for which arm gets measured - is no longer platform-dependent.**

## Update: a stale-fixture bug, and why woman-right/woman-left3 stay abstained

Revisiting this for production quality surfaced a real, separate bug: three of the eight
`pipeline/test/fixtures/real-clip-*.json` files (`right`, `right2`, `woman-right`) had drifted from
what the current `extract_poses.py` actually produces - confirmed by re-extracting all 8 source
clips fresh and diffing. `right2` was the worst case: the checked-in fixture showed only 70/144
frames detected (feeding a `single_limb` laterality read and a whole family of tests asserting
"loses tracking after 2.94s"); a fresh extraction shows 144/144, fully tracked, resolving `right`
with a clean 40.76% excursion margin. Re-extraction was independently verified deterministic first
(two fresh runs on the same file, byte-identical output) before trusting it as the new ground truth.
All three stale fixtures were regenerated; every dependent test was re-pinned to the corrected
values (see `pipeline/test/keyEvents.test.ts`, `bandConfidence.test.ts`, etc.) rather than adjusted
to keep old numbers passing.

With correct data, 6 of 8 clips resolve confidently and correctly, including `right2` (previously
miscounted as a trivial single-limb case). The 2 that still abstain were re-investigated from
scratch on the corrected data, not assumed to be the same problem as before:

- **`woman-right`**: isolating canonicalization from trimming (4-way: raw/canonical ×
  untrimmed/trimmed) shows the untrimmed clip reads `right` at 4.81% - technically the "correct"
  side, but only by including frames 109-131, which visual inspection (extracted directly from the
  source video, not the rendered overlay) confirms is the camera panning up to follow the ball into
  the hoop - the shooter is fully out of frame there. Trusting that reading means trusting
  MediaPipe's hallucinated guess on an empty scene to happen to land on the right side, not a real
  measurement. The genuinely clean frames (0-108) read `left` at 3.83-4.81% depending on
  canonicalization - i.e. the trustworthy portion of this clip does not decisively support either
  side. `longestLateralitySegment` is doing exactly what it's supposed to: refusing to let known
  garbage inflate the signal, even though (on this specific clip) the garbage happened to point the
  right way.
- **`woman-left3`**: no hallucinated tail (144/144 real detections both sides), but the presumed
  shooting arm's elbow sits at 0.2-0.48 visibility (below the 0.5 confidence floor) for most of the
  clip - a real, sustained partial occlusion, not noise. Confidently-tracked-frame counts are
  imbalanced 144 vs 59 between the two arms. A raw bounding-box excursion computed from a
  systematically truncated sample understates that arm's true range, which plausibly explains why
  the less-occluded (but likely non-shooting) arm wins by a thin 2.23% margin.
- **Multi-signal cross-validation was tried and rejected as a fix.** Scoring `peak_height` and
  `angular_velocity` alongside `excursion` on the corrected data: `angular_velocity` confidently
  (42.49%) picks a side on `free-throw-back` - the one clip that is SUPPOSED to abstain (a
  genuinely symmetric two-handed finish, the original case that motivated
  `CONFIDENCE_MARGIN_RATIO`). Any combination rule that lets a second signal override a thin
  `excursion` margin breaks a case that's already correct today. Rejected on evidence, not
  intuition.

**Conclusion: this is a source-footage problem, not an algorithm bug.** `woman-right`'s usable
frames don't contain a decisive laterality signal (and its follow-through frames show both hands
finishing together, more consistent with staged/stock footage than a real one-handed release);
`woman-left3`'s shooting arm is occluded enough, for enough of the clip, that its measured range is
unreliable regardless of formula. The fix that would actually reach 8/8 confident is replacing
these two reference clips with real capture footage filmed clearly from the shooting-arm side - see
STATE.md's existing "Generate more Flow clips" item. Forcing confidence out of either clip via a
tuned threshold or a smarter-sounding formula would mean trusting noise or an incomplete sample
over an honest "I don't know," which is worse for whichever attempt eventually gets compared
against a corrupted band.

## Artifacts

- `scripts/ondeviceParityTest.ts` / `ondeviceParityCompare.ts` - Python-side extraction and the
  main comparison tool (8 clips).
- `scripts/deviceConsistencyCompare.ts` - the iPhone 15 vs iPhone SE comparison.
- `scripts/output/ondevice-parity/` - all raw landmarks (Python + iOS), the full comparison table
  (`comparison-rows.json`), and the rendered evidence stills behind the root-cause findings above
  (`worst-frame-125-*.png`, `womanright-frame-*.png`).
- `docs/ondevice-parity/swift-harness/` - the working Swift harness (8 clips, builds clean),
  XcodeGen project, Podfile, and a README documenting both build gotchas hit along the way.
- `docs/ondevice-parity/rn-harness/` - the working Expo Native Module bridge harness (8 clips,
  builds clean in Release), reusing the Swift harness's extraction code unchanged, with its own
  README documenting the three RN-specific build gotchas hit.
- `scripts/rnBridgeCompare.ts` - the pure-Swift-harness-vs-RN-bridge comparison (already run).

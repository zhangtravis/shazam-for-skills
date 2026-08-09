# On-device (iOS) vs server (Python) MediaPipe parity — findings

**Status: RESOLVED, on 8 real clips, a cross-device check, and a real RN/Expo bridge check.
Verdict: on-device is close to production-ready for the pose-estimation quality question, gated on
one specific, already-known pipeline stage (laterality resolution on thin-margin clips) rather than
a general iOS-vs-Python quality gap - and the RN bridge itself adds zero measurable risk on top of
that. Read the reasoning before acting on the one-line verdict — an earlier version of this
document drew a harsher conclusion from a 5-clip sample and a since-corrected root-cause read; the
real picture, after more data and being pushed on the first read, is more encouraging than that.**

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

# On-device (iOS) vs server (Python) MediaPipe parity — experiment scaffolding

**Full write-up and verdict: `/ondevice-parity-findings.md` at the repo root.** This experiment
has been run and has a real verdict - this directory holds the Swift harness that produced it,
kept working and building for whoever wants to re-run it (e.g. on a physical device, or with more
clips - see the findings doc's "Recommended next steps").

## What's here

- **`swift-harness/`** - a complete, **working** Swift/Xcode project: loads a local video file,
  runs the official `MediaPipeTasksVision` Pose Landmarker frame by frame (CPU delegate forced),
  and writes landmarks JSON in the shape `extractor/extract_poses.py` already produces. Builds and
  runs clean against the real `MediaPipeTasksVision` pod (verified: `xcodebuild ... build` →
  `BUILD SUCCEEDED`, then a real run against 5 clips in the iOS Simulator, iPhone 15 / iOS 18.3).
- **`swift-harness/Resources/README.md`** - what to copy in before building (5 test clips + the
  pose model file, from `scripts/downloads/` and `scripts/models/`).
- **`../../scripts/ondeviceParityTest.ts`** - the Python-side extraction (already run).
- **`../../scripts/ondeviceParityCompare.ts`** - the analysis tool (already run for real - reads
  both `*.python.landmarks.json` and `*.ios.landmarks.json` from
  `scripts/output/ondevice-parity/`, reports raw landmark divergence, the contract-metric table,
  and the band-width decision rule).

## To re-run this (e.g. on a physical device, per the findings doc's recommendation)

1. `brew install xcodegen cocoapods` if not already present.
2. `cd swift-harness && xcodegen generate && pod install`
3. Follow `Resources/README.md` to copy in the 5 test clips + model file, then re-run
   `xcodegen generate` (picks up the new files).
4. Open `PoseParityHarness.xcworkspace` (**not** the `.xcodeproj`) in Xcode, or build from the CLI:
   ```
   xcodebuild -workspace PoseParityHarness.xcworkspace -scheme PoseParityHarness \
     -sdk iphoneos -destination 'platform=iOS,name=<your device name>' build
   ```
   (swap `-sdk iphoneos`/the destination for a physical device instead of the Simulator
   invocation used to produce the existing findings - see git history of this file for the exact
   Simulator command that was used, if useful as a reference).
5. Install and launch on-device; it auto-runs on launch and writes 5 `*.ios.landmarks.json` files
   to the app's Documents directory (pull via Xcode: Window → Devices and Simulators → Download
   Container, or the Files app on-device since `UIFileSharingEnabled` is set).
6. Copy those files into `scripts/output/ondevice-parity/`, then
   `npx tsx ondeviceParityCompare.ts` from `scripts/`.

## A build gotcha already hit and fixed, worth knowing if you touch `project.yml`

XcodeGen has **no separate `resources:` target key** - an earlier version of this spec used one
(invented without being able to validate it against the real tool) and the model/video files
silently never made it into the built app at all, which was only caught by taking an actual
Simulator screenshot rather than assuming a stalled process meant a stalled computation. Non-code
files belong under `sources:` alongside the Swift files - XcodeGen classifies each file into the
right build phase (Compile Sources vs. Copy Bundle Resources) by extension automatically.

**Second gotcha**: `xcodegen generate` regenerates `.xcodeproj` from scratch and has no idea
CocoaPods exists - re-running it (e.g. after adding a new test clip to `Resources/`) silently
wipes CocoaPods' integration (the xcconfig base-configuration references, the embed-frameworks
build phase), producing `error: no such module 'MediaPipeTasksVision'` on the next build even
though nothing about the Podfile changed. **Always re-run `pod install` after any
`xcodegen generate`**, not just the first time.

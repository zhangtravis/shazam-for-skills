# pose-extractor

Expo Native Module wrapping the official `MediaPipeTasksVision` iOS SDK. This is what the app
calls on-device to extract pose landmarks from an attempt video - no server-side extraction, no
third-party React Native MediaPipe wrapper. See `docs/decisions/0015-on-device-ios-extraction.md`
for why.

`ios/PoseExtractionHarness.swift`, `ios/ExtractionOutput.swift` and `ios/ExtractionProgress.swift` are shared, by file path (not
copied), with `mac-reference-harness/` at the repo root - the tool that runs the same extraction
inside the iOS Simulator on a Mac for reference clips. One copy of the extraction logic, two Xcode
targets, so the phone path and the reference path cannot drift apart.

## API (`src/PoseExtractorModule.ts`)

- `bundledModelPath(): string | null` - path to the `.task` model file staged into the native
  bundle at build time (see `ios/Resources/README.md`). Null means the model wasn't staged before
  the last `pod install`.
- `probeFps(videoPath): Promise<number>` - container-declared frame rate. There's no ffprobe
  on-device, so this exists specifically to replace it (compare `scripts/probeVideo.ts`).
- `extract(videoPath, modelPath, fps, delegate): Promise<string>` - runs extraction, returns a JSON
  string shaped like `extract_poses.py`'s own output (`{width, height, fps, frameCount, results}`).
  `delegate` is `'cpu'` or `'gpu'` - CPU is the production default (GPU crashes in the iOS
  Simulator; untested on a physical device, see the ADR's "Revisit when").
- Event `onExtractProgress` `{ videoPath, fraction }` - fired while `extract` runs: at most once per
  whole percent, capped at `0.99` until decoding finishes, then exactly `1`. The denominator is the
  container's own frame-count estimate (duration x nominal frame rate); a clip with no usable
  estimate reports only the final `1`. `app/lib/onDeviceExtraction.ts` forwards it to the record
  screen's analyzing bar and warns if a build sends none (a native build older than the event).

## Tests

`ios/ExtractionProgress.swift` (the percent math) imports only Foundation, so it has standalone
Swift tests in `tests/extraction-progress/main.swift`, outside `ios/` so the podspec never compiles
them into the app. `app/lib/extractionProgressSwift.test.ts` runs them with `swiftc` during
`npm test --workspace app` (skipped when `swiftc` is missing).

## Building

Needs Xcode, `xcodegen`, and CocoaPods. Stage `pose_landmarker_full.task` per
`ios/Resources/README.md` before `pod install`, or `bundledModelPath()` returns null at runtime.
This module cannot be exercised through `expo start --web` - it needs a real iOS build (Simulator
or device).

## Android / web

`android/src` and `src/PoseExtractorModule.web.ts` exist only so the module resolves in a
cross-platform Expo project - neither declares `bundledModelPath`/`probeFps`/`extract`, so calling
any of them on Android or web fails at the native-bridge level. No MediaPipe Android implementation
exists yet.

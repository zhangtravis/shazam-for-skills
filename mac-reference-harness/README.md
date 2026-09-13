# mac-reference-harness

Runs reference-clip pose extraction on a Mac, using the exact same Swift extraction code the app
uses on the phone. This is what makes "reference clips and attempts share one instrument" true in
practice - see `docs/decisions/0015-on-device-ios-extraction.md`.

`MediaPipeTasksVision` has no macOS/Catalyst target (confirmed via `pod spec cat
MediaPipeTasksVision`), so "the same implementation on Mac" means the same iOS binary, hosted by
the iOS Simulator - not a native macOS build. Simulator CPU delegate on Apple Silicon runs the
real arm64 instruction stream, which is why that's a valid accuracy proxy (not a latency one).

`project.yml`'s `sources:` list points directly at `../app/modules/pose-extractor/ios/
ExtractionOutput.swift`, `PoseExtractionHarness.swift` and `ExtractionProgress.swift` as individual
files - not copies. Editing
extraction logic in one place changes it for both this tool and the app; there is no second copy
to keep in sync. Adding a file to that shared set means adding it to `project.yml` and re-running
`xcodegen generate` + `pod install`, or this target stops compiling.

## Building

```
brew install xcodegen cocoapods   # once
cd mac-reference-harness
xcodegen generate
pod install
```

Re-run `pod install` after every `xcodegen generate` - regenerating the Xcode project wipes
CocoaPods' integration, and it doesn't get reapplied on its own.

Stage clips into `Resources/` and the model (`pose_landmarker_full.task`, from `scripts/models/`)
before building - both are gitignored (`Resources/*.mp4`, `Resources/*.task`).

## Usage

Not run directly - `scripts/ingestReferencesIOS.ts` (via `scripts/iosExtraction.ts`) drives the
whole cycle: stage a clip, build, boot/install into the iOS Simulator, launch, poll for the output
JSON, feed it into the normal `analyzeReferenceClip` / `rebuildReferenceBand` path. See
`npm run ingest-references-ios [skillId]` from `scripts/`.

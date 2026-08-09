# Stage the model before building

Copy `pose_landmarker_full.task` from `scripts/models/` (repo root) into this directory before
running `npx expo prebuild` / `pod install` - the SAME file every other extraction path in this
repo uses (see `PoseExtractionHarness.swift`'s own doc comment for why a different model release
would confound the on-device-vs-server comparison this module's design is built on).

Gitignored here (`*.task`), same as `scripts/models/` at the repo root - don't commit it.

If you add a new clip/model and get `bundledModelPath()` returning null at runtime, this is why -
the file wasn't here when `pod install` last ran the resource-bundling step.

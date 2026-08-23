# Stage the model before building

**Local Xcode build**: copy `pose_landmarker_full.task` from `scripts/models/` (repo root) into
this directory before running `npx expo prebuild` / `pod install` - the SAME file every other
extraction path in this repo uses (see `PoseExtractionHarness.swift`'s own doc comment for why a
different model release would confound the on-device-vs-server comparison this module's design is
built on).

**EAS Build**: staged automatically by `app/eas-hooks/stage-pose-model.js`, wired via
`app/package.json`'s `eas-build-pre-install` script. This exists because EAS Build uploads the
project as a tarball that respects `.gitignore` - a real cloud build never receives this file
otherwise, and `bundledModelPath()` returns null at runtime with no build-time error at all
(confirmed live on a real installed dev-client build). The hook fetches the same model release
`scripts/fetchModel.ts` does, from the same public URL - one canonical source either way.

Gitignored here (`*.task`), same as `scripts/models/` at the repo root - don't commit it.

If you build locally and get `bundledModelPath()` returning null at runtime, this is why - the
file wasn't here when `pod install` last ran the resource-bundling step.

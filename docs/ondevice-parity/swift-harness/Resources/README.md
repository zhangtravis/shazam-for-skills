# Resources to add before building

XcodeGen's `project.yml` (one directory up) lists this whole `Resources/`
folder under the target's `sources:` (XcodeGen classifies non-code files
into Copy Bundle Resources by extension automatically - there's no separate
`resources:` key), so anything placed directly in here gets copied into the
app bundle automatically on the next `xcodegen generate` - no project-file
editing needed.

Copy in, unmodified:

1. **The 5 test clips**, from `scripts/downloads/` at the repo root:
   - `free-throw-right.mp4`
   - `free-throw-right2.mp4`
   - `free-throw-right3.mp4`
   - `free-throw-woman-right.mp4`
   - `free-throw-woman-top-right.mp4`

   These are the exact same 5 files `scripts/ondeviceParityTest.ts` already
   ran through the Python extractor (see
   `scripts/output/ondevice-parity/python-results.json` and the
   `*.python.landmarks.json` files next to it) - using the same clips is
   what makes this a same-input comparison rather than two different
   experiments.

2. **The pose model**, from `scripts/models/pose_landmarker_full.task` at
   the repo root - the SAME file, not whatever a MediaPipe sample project
   downloads by default. See `PoseExtractionHarness.swift`'s doc comment on
   why a different model file would confound the result.

Both are gitignored at the repo root (`scripts/downloads/`,
`scripts/models/`) and stay gitignored here too - don't commit multi-MB
video/model files into this docs directory.

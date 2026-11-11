# tracker

Python workspace that will run on the GPU server (ADR `docs/decisions/0022-gpu-server-tracking.md`).
It decodes a video and emits the `ClipTracks` contract (`pipeline/src/tracks.ts` is the authority).
Today it does body tracking with MediaPipe Pose; object trackers and the Modal service build on it.

## Modules

- `contract.py`: pydantic `ClipTracks`, a field-for-field mirror of `pipeline/src/tracks.ts`. Dump with `model_dump_json(by_alias=True)` (camelCase). Round-trips `pipeline/test/fixtures/tracks-contract-v1.json`.
- `video.py`: `probe()` and `frames()`. Frames are in display orientation (the display matrix is applied, so iPhone portrait clips come back upright and `probe()` reports post-rotation width/height). `timestamp_ms` is each frame's presentation timestamp rebased to 0, never `index / fps`, so variable-frame-rate and slow-motion clips are correct.
- `body_mediapipe.py`: `track_body(path, model_path)`. Same `PoseLandmarker` options as the deprecated `extractor/` (VIDEO mode, `num_poses=1`); landmarks quantized to 4 decimals; undetected frames carry no `image`/`world` keys.
- `cli.py`: `uv run python -m tracker.cli track <video> --out tracks.json.gz`. `--object name=prompt` is parsed but object tracking is not implemented yet and exits with an error.

## Setup

```
npm run fetch-model --workspace scripts   # also copies the model to tracker/models/ (gitignored)
cd tracker
uv venv --python 3.12                      # MediaPipe has no 3.13 wheels
uv pip install -e ".[dev]"
uv run pytest -m "not slow"
uv run pytest                              # includes the real-clip comparison; skips if the clip is absent
```

Tests that need the model skip with a reason when it is missing.

## Verified on a real clip

The slow test compares `track_body` against an existing extraction of the same clip. Both inputs are gitignored local files, passed by environment variable (no video is committed):

```
M=/path/to/scripts/output/tennis-e2e/full
TRACKER_REAL_CLIP=$M/fh-dimitrov.mp4 TRACKER_REAL_CLIP_LANDMARKS=$M/fh-dimitrov.landmarks.json \
  uv run pytest -s tests/test_body.py -m slow
```

Measured on `fh-dimitrov.mp4`: 599/599 frames, per-landmark world distance median 0.0038 m, p90 0.0146 m (thresholds: both below 0.03 m). The test skips, naming both variables, when they are unset.

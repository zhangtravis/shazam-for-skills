# tracker

Python workspace that will run on the GPU server (ADR `docs/decisions/0022-gpu-server-tracking.md`).
It decodes a video and emits the `ClipTracks` contract (`pipeline/src/tracks.ts` is the authority).
It does body tracking with MediaPipe Pose and has three candidate object trackers; the Modal service builds on it.

## Modules

- `contract.py`: pydantic `ClipTracks`, a field-for-field mirror of `pipeline/src/tracks.ts`. Dump with `model_dump_json(by_alias=True)` (camelCase). Round-trips `pipeline/test/fixtures/tracks-contract-v1.json`.
- `video.py`: `probe()` and `frames()`. Frames are in display orientation (the display matrix is applied, so iPhone portrait clips come back upright and `probe()` reports post-rotation width/height). `timestamp_ms` is each frame's presentation timestamp rebased to 0, never `index / fps`, so variable-frame-rate and slow-motion clips are correct.
- `body_mediapipe.py`: `track_body(path, model_path)`. Same `PoseLandmarker` options as the deprecated `extractor/` (VIDEO mode, `num_poses=1`); landmarks quantized to 4 decimals; undetected frames carry no `image`/`world` keys.
- `objects/`: object trackers behind one `ObjectTracker` protocol (`base.py`): `track(frames, prompt)` returns exactly one entry per frame, a normalized box wholly inside the image or `None` (not seen, or below the trackers' shared floor `MIN_CONFIDENCE = 0.05`). `get_object_tracker(name)` builds one by registry key without loading weights (they load on first `track()`, once per process); `TRACKER_FOR_KIND` picks one per object kind. Each adapter takes its model as an injected callable, so the CPU tests need no ML libraries.
  - `owlv2.py`: per-frame open-vocabulary detection, highest-scoring box per frame. Apache 2.0, hence the provisional default.
  - `sam3.py`: text prompt, segmented and tracked through the clip by SAM 3 (via `transformers`, not Meta's `sam3` package; the module docstring says why). Its weights' "SAM License" is unconfirmed for commercial use, so it is a candidate only.
  - `tracknet.py`: ball heatmap from three consecutive frames; ignores the prompt. Runs the TrackNetV4 project's TrackNetV2 tennis checkpoint on Keras 3's torch backend (no TensorFlow).
- `thresholds.py`: `DRAW_CONFIDENCE` per kind, the bar below which an observation is not drawn.
- `eval.py`: accuracy against hand-clicked points. `score(tracks_by_clip, labels, calibrations)` gives, per point kind (`ball`, `racket`, `wrist`, `elbow`), `within_tolerance_rate`, `coverage`, and a precision curve over confidence thresholds 0.00 to 0.95 (`lowest_threshold_at_precision(result, 0.95)` is what ADR 0023 uses for `DRAW_CONFIDENCE`). Tolerances: ball max(1.5 x radius, 6 px scaled to the clip's long edge); racket: two clicks per frame (`racketButt`, `racketTip`), scored by the distance from the tracker's box CENTRE to their midpoint, within 15% of that frame's butt-to-tip length (a frame missing a click is `unscorable`); wrist/elbow 4% of tracked torso length, scored against whichever tracked side is nearer the label (the matched side is reported). A confident detection where the label says "not visible" is a false detection. A visible ball label with no `ballRadius` calibration is skipped, counted as `unscorable` and warned about; it never aborts the run. Commands: `uv run python -m tracker.eval frame-list <clips>... --root <repo> --out eval/frame-list.json` (6 frames per clip over the middle 90%, with presentation timestamps) and `uv run python -m tracker.eval <tracks-dir> <labels-dir>` (tracks as `<clip>.json.gz`, labels as `<clip>.json`).
- `cli.py`: `uv run python -m tracker.cli track <video> --out tracks.json.gz`. `--object name=prompt` is parsed but not yet wired to the object trackers and exits with an error.

`TRACKER_FOR_KIND` and `DRAW_CONFIDENCE` are provisional (OWLv2 everywhere, 0.5 everywhere) until ADR 0023 measures the candidates on the hand-labelled set.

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

### Object-tracker models (the `gpu` extra)

`uv pip install -e ".[dev,gpu]"` adds pinned `torch`, `torchvision`, `transformers` and `keras`. Weights are baked into the server image at build time and never downloaded while serving; each adapter reads a local path from an environment variable and fails loudly, naming it, when it is unset or missing:

| Tracker | Variable | Expected weights |
|---|---|---|
| `owlv2` | `OWLV2_CHECKPOINT` | directory: snapshot of `google/owlv2-base-patch16-ensemble` at revision `cfd3195ba4ea9592eec887ded089f4c08eff231d` (JSON/TXT files + `model.safetensors`) |
| `sam3` | `SAM3_CHECKPOINT` | directory: snapshot of the gated `facebook/sam3` (Hugging Face access approval required) at revision `3c879f39826c281e95690f02c7821c4de09afae7` |
| `tracknet` | `TRACKNET_WEIGHTS` | file: `new_tennis/best_model_base_new_data_e28.keras` from the TrackNetV4 maintainers' Drive folder (link and sha256 in `objects/tracknet.py`) |

```
TRACKER_REAL_CLIP=/path/to/fh-dimitrov.mp4 OWLV2_CHECKPOINT=... TRACKNET_WEIGHTS=... uv run pytest -s -m gpu
```

runs each adapter on the first 2 seconds of the clip and checks every observation is inside the image, above the floor, with its centre in its box. One more test proves OWLv2's boxes land on the right pixels (its frames are padded to a square before inference, and a mis-scaled y would otherwise be hidden by clamping): on every 5th frame, a confident "tennis racket" box centre must sit within one torso length of the nearer MediaPipe wrist on at least 90% of frames. Each case skips, naming what is missing. They also run (slowly) on a Mac without CUDA. Measured 2026-11-11 on `fh-dimitrov.mp4` on a Mac: OWLv2 ("tennis ball") 60/60 frames above the 0.05 floor, TrackNet 2/60; racket box vs nearer wrist 100% of 114 confident frames within one torso length (median 0.37), against 59% when y is deliberately scaled by the frame height instead of max(h, w). SAM 3 has not run on real weights yet (gated); its `transformers` call sequence was exercised with random weights.

## Verified on a real clip

The slow test compares `track_body` against an existing extraction of the same clip. Both inputs are gitignored local files, passed by environment variable (no video is committed):

```
M=/path/to/scripts/output/tennis-e2e/full
TRACKER_REAL_CLIP=$M/fh-dimitrov.mp4 TRACKER_REAL_CLIP_LANDMARKS=$M/fh-dimitrov.landmarks.json \
  uv run pytest -s tests/test_body.py -m slow
```

Measured on `fh-dimitrov.mp4`: 599/599 frames, per-landmark world distance median 0.0038 m, p90 0.0146 m (thresholds: both below 0.03 m). The test skips, naming both variables, when they are unset.

## Labelling frames

`eval/frame-list.json` lists the frames to label (25 clips x 6): the 15 `test_vids/forehand` phone clips and 10 forehand reference clips. Clips are named by file stem plus a path relative to the repo root; no video is committed. To label a clip, open `devtools/label-frames/index.html` in Chrome from disk, load `eval/frame-list.json` and that clip's video file (the file stem selects the entry), click each point (racket butt AND tip, or Not visible) on each frame, click the ball centre and edge once, then Save (it refuses a visible ball with no calibration). Labels autosave to the browser's localStorage per clip and are restored on reload; the tool seeks to each frame's timestamp plus half a frame period, like the still renderer. `node devtools/label-frames/check-seek.mjs tracker/eval/frame-list.json <video>...` (Google Chrome + Playwright) proves the displayed frame matches `tracker.video.frames()`. Move the downloaded `<clip>.json` into `eval/labels/`. `ballRadius` is stored as a fraction of the clip's long edge.

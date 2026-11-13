# tracker

Python workspace that will run on the GPU server (ADR `docs/decisions/0022-gpu-server-tracking.md`).
It decodes a video and emits the `ClipTracks` contract (`pipeline/src/tracks.ts` is the authority).
It does body tracking with MediaPipe Pose, has three candidate object trackers, and runs on Modal as an authenticated submit endpoint plus a GPU job (`modal_app.py`; deploy and secrets in `docs/DEPLOYMENT.md` § GPU tracker).

## Modules

- `contract.py`: pydantic `ClipTracks`, a field-for-field mirror of `pipeline/src/tracks.ts`. Dump with `model_dump_json(by_alias=True)` (camelCase). Round-trips `pipeline/test/fixtures/tracks-contract-v1.json`.
- `video.py`: `probe()` and `frames()`. Frames are in display orientation (the display matrix is applied, so iPhone portrait clips come back upright and `probe()` reports post-rotation width/height). `timestamp_ms` is each frame's presentation timestamp rebased to 0, never `index / fps`, so variable-frame-rate and slow-motion clips are correct. `frames(path, max_long_edge=N)` shrinks upright frames longer than `N` on their long edge (area averaging, aspect kept); `probe()` always reports the source size. Every frame's array is C-contiguous: FFmpeg pads rows (a 1080 px row of 3240 bytes is stored in 3264), and MediaPipe read a padded, unrotated 1080x1920 clip as noise (1/171 frames detected, `no_person`) until 1.1.1 packed them.
- `body_mediapipe.py`: `track_body(path, model_path, max_long_edge=None)` decodes as it goes; `track_body_frames(frames, model_path)` takes frames already decoded (what `track_clip` uses when objects need the clip in memory anyway). Same `PoseLandmarker` options as the deprecated `extractor/` (VIDEO mode, `num_poses=1`); landmarks quantized to 4 decimals; undetected frames carry no `image`/`world` keys.
- `objects/`: object trackers behind one `ObjectTracker` protocol (`base.py`): `track(frames, prompt)` returns exactly one entry per frame, a normalized box wholly inside the image or `None` (not seen, or below the trackers' shared floor `MIN_CONFIDENCE = 0.05`). `get_object_tracker(name)` builds one by registry key without loading weights (they load on first `track()`, once per process); `TRACKER_FOR_KIND` picks one per object kind. Each adapter takes its model as an injected callable, so the CPU tests need no ML libraries.
  - `owlv2.py`: per-frame open-vocabulary detection, highest-scoring box per frame per prompt. Apache 2.0, hence the provisional default. It also has `track_prompts(frames, prompts)`, the optional `MultiPromptTracker` capability: every prompt is scored in one forward pass (ball and racket cost one image encoding), each prompt post-processed on its own logits so a box is never dropped from one prompt for scoring higher on another. Preprocessing runs on the GPU and the forward pass under float16 autocast (CPU runs stay float32); see "Speed" below.
  - `sam3.py`: text prompt, segmented and tracked through the clip by SAM 3 (via `transformers`, not Meta's `sam3` package; the module docstring says why). Its weights' "SAM License" is unconfirmed for commercial use, so it is a candidate only.
  - `tracknet.py`: ball heatmap from three consecutive frames; ignores the prompt. Runs the TrackNetV4 project's TrackNetV2 tennis checkpoint on Keras 3's torch backend (no TensorFlow).
- `progress.py`: stage names and weights, `overall_fraction(stage, done, total)`, `StageTimer` (the report's `stageSeconds`) and `ProgressReporter` (the app's progress bar). `STAGE_WEIGHTS` are provisional; recalibrate them from the `stageSeconds` of real jobs.
- `thresholds.py`: `DRAW_CONFIDENCE` per kind, the bar below which an observation is not drawn.
- `eval.py`: accuracy against hand-clicked points. `score(tracks_by_clip, labels, calibrations)` gives, per point kind (`ball`, `racket`, `wrist`, `elbow`), `within_tolerance_rate`, `coverage`, and a precision curve over confidence thresholds 0.00 to 0.95 (`lowest_threshold_at_precision(result, 0.95)` is what ADR 0023 uses for `DRAW_CONFIDENCE`). Tolerances: ball max(1.5 x radius, 6 px scaled to the clip's long edge); racket: two clicks per frame (`racketButt`, `racketTip`), scored by the distance from the tracker's box CENTRE to their midpoint, within 15% of that frame's butt-to-tip length (a frame missing a click is `unscorable`); wrist/elbow 4% of tracked torso length, scored against whichever tracked side is nearer the label (the matched side is reported). A confident detection where the label says "not visible" is a false detection. A visible ball label with no `ballRadius` calibration is skipped, counted as `unscorable` and warned about; it never aborts the run. Commands: `uv run python -m tracker.eval frame-list <clips>... --root <repo> --out eval/frame-list.json` (6 frames per clip over the middle 90%, with presentation timestamps) and `uv run python -m tracker.eval <tracks-dir> <labels-dir>` (tracks as `<clip>.json.gz`, labels as `<clip>.json`).
- `track_clip.py`: `track_clip(video, objects)` is the one entry point the server and the CLI share: body on every frame, then each `ObjectSpec(name, prompt)` through the tracker named by `TRACKER_FOR_KIND.get(name, TRACKER_FOR_KIND["default"])`, validated as `ClipTracks`. Every frame is decoded at most `MAX_TRACKING_LONG_EDGE = 1920` px on its long edge (no model looks closer: OWLv2 pads to 960, SAM 3 works at 1008), so a 4K clip costs what a 1080p one does. Coordinates are normalized and `VideoMeta` keeps the source size, so the contract is unchanged. With objects, the clip is decoded once and shared by the body tracker and every object tracker; objects routed to a tracker with `track_prompts` share one pass. Without objects, body tracking streams its own decode. A tracker with `load()` (`PreloadableTracker`, OWLv2) has its weights loaded as a separate `load` stage first. `on_progress(stage, done, total)` hears the `decode`, `body`, `load` and `objects` stages. It raises `TrackingError`, whose message is safe to send to the API, in three cases, with the real error chained:
  - an undecodable video: "the video could not be decoded";
  - a clip whose decoded frames would exceed `DECODED_FRAMES_BUDGET_BYTES`: "the video is too long to track". The budget is about 12.2 GB, derived in the source from the container's 16 GiB; the clip is refused before any tracking, so the job never ends in an out-of-memory kill;
  - an object whose tracker has no weights or libraries here, naming the tracker and object. The pose model path is `$TRACKER_POSE_MODEL`, else `tracker/models/pose_landmarker_full.task` in a source checkout.
- `service.py`: what the Modal app runs, testable without Modal. `run_job(request, http)` (returns the job's report `{clipId, status, trackerVersion, gpuSeconds, stageSeconds}`, as does the Modal `track` function; `stageSeconds` splits the time into `download`, `decode`, `body`, `load`, `objects`, `upload`) downloads the video from a signed URL into a temporary directory (deleted afterwards; refused over `MAX_VIDEO_BYTES` = 500 MB), runs `track_clip`, PUTs the tracks to a signed upload URL as a gzip file (`Content-Type: application/gzip`, no `Content-Encoding`, so readers gunzip explicitly), then POSTs the callback (`x-tracker-secret`; tried 3 times, 2 s then 4 s apart). While it runs, a background `ProgressReporter` (`progress.py`) POSTs `{clipId, status: "progress", stage, fraction}` to the same callback URL at most once a second; it is best-effort, never slows the job, stops for good on a 4xx (an API older than progress answers 400) and is closed before the final callback. It sends `"ok"` only after the PUT succeeded; any failure becomes a short reason in the callback (`could not download the video`, `the video file is too large`, `could not upload the tracks`, a `TrackingError`'s message, or `tracking failed`) and a full traceback in the log, which never contains the signed URLs. With `callbackUrl: null` (scripts poll Storage) a failure raises instead. `handle_submit` checks `Authorization: Bearer` in constant time before reading the body, validates the camelCase `TrackRequest` (400 on a bad body, without echoing it), and spawns the job (202 `{callId}`). `UrllibHttpClient` is the real HTTP client (standard library only). The tracker never imports or talks to Supabase.
- `modal_app.py` (outside the package): the Modal shell. Image from `uv.lock` (extras `gpu`, `serve`), MediaPipe pose model (sha256-pinned) and OWLv2 snapshot (revision-pinned) fetched at image build time, `track` on an `A10` with a 900 s timeout and 16 GiB, `submit` as a CPU FastAPI endpoint, both reading the Modal secret `skill-issue-tracker`. Top-level imports are `modal` and the standard library only, because `modal deploy` runs it from the Modal CLI's own environment.
- `call_track.py` (outside the package): calls the deployed `track` function directly, for scripts such as `scripts/trackReferences.ts` (which runs it as `uv run --project tracker python tracker/call_track.py` from the repo root, one child per clip, and forwards exactly one SIGTERM to it on Ctrl-C), skipping the HTTP `submit` endpoint and its token (`modal` authenticates as the logged-in workspace member). `uv run python call_track.py < request.json`. The camelCase `TrackRequest` comes from stdin, never argv, because it carries signed URLs. It is validated first and `callbackUrl` must be null; the report is the return value. It prints one JSON line `{"report": ..., "wallSeconds": ...}` on stdout, only on success. The call is `spawn`ed and waited on with `get(timeout=WAIT_TIMEOUT_SECONDS)`, which is `modal_app.TRACK_TIMEOUT_SECONDS` (900 s) plus 60 s. On a timeout, Ctrl-C, SIGTERM (a handler raises so cleanup runs) or any other error it calls `cancel(terminate_containers=True)`, so a killed script does not leave a container billing until the server timeout. A failure is one stderr line and exit code 1.
- `cli.py`: `uv run python -m tracker.cli track <video> --out tracks.json.gz [--object ball="tennis ball" ...]`, the same `track_clip` the server runs. Object names must be identifiers and unique. An object tracker's weights come from the variables below; a missing one exits 1 naming it.

`TRACKER_FOR_KIND` and `DRAW_CONFIDENCE` are provisional (OWLv2 everywhere, 0.5 everywhere) until ADR 0023 measures the candidates on the hand-labelled set.

## Setup

```
npm run fetch-model --workspace scripts   # also copies the model to tracker/models/ (gitignored)
cd tracker
uv venv --python 3.12                      # MediaPipe has no 3.13 wheels
uv pip install -e ".[dev]"                 # dev includes the modal package, so tests import modal_app.py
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

The service is live-verified on Modal (see "Latest server verification" below). Before that, as a stand-in, `run_job` ran for real on a Mac CPU (2026-11-11). It used real MediaPipe and real OWLv2 for `ball` ("tennis ball") and `racket` ("tennis racket") on a 3 s, 90-frame, 720p30 cut of `fh-dimitrov.mp4`. One local HTTP server on 127.0.0.1 served the video by URL, took the tracks PUT and received the callback.
- Order and contract: GET, PUT, POST. The PUT body parsed as `ClipTracks` (90 frames, body detected 90/90; objects seen ball 85/90 and racket 90/90 above the 0.05 floor, ball 32/90 and racket 90/90 at the provisional 0.5). The tracks were 61.7 KB gzipped. The callback was `{"status": "ok", "gpuSeconds": 228.9, ...}` with `x-tracker-secret`.
- Wall time: 228.9 s, so 76 s per clip second on CPU. Body took 1.8 s; each OWLv2 object took about 113 s (1.3 s a frame). The GPU number is the open measurement.
- Peak RSS: 3.34 GB with 0.25 GB of decoded frames.
- After the 1920 px decode cap and the `application/gzip` upload, the same run gave identical tracks (61,707 gzipped bytes), took 229.3 s and peaked at 3.5 GB RSS. The PUT carried `Content-Type: application/gzip`, no `Content-Encoding`, and a body starting `1f 8b`.
- The same second upscaled to 4K (30 frames, 3840x2160) also ran. Frames were decoded for tracking at 1920x1080 (0.19 GB instead of 0.75 GB at full size). `VideoMeta` reported 3840x2160. It peaked at 3.24 GB RSS and took 86.6 s.

## Speed

Measured 2026-11-12 on the production A10 (tracker 1.1.0, ball and racket via OWLv2):

| Clip | 1.0.0 | 1.1.0 | decode | body | objects |
|---|---|---|---|---|---|
| 1080x1920, 245 frames | ~190 s (est. from 0.39 s/frame/object) | 13.9 s | 2.8 s | 3.1 s | 8.0 s |
| 2160x3840, 171 frames | 180.6 s | 25.3 s | 15.1 s | 3.7 s | 6.4 s |

A fresh container adds about 4 s of imports and 4 s of loading OWLv2. A real phone forehand (105 frames, 1080p) took 96.6 s on 1.0.0, 87.5 s of it OWLv2.

What changed, and the measurement behind each:
- OWLv2 preprocessing moved from the CPU (433 ms a frame: pad to a square, blur, resize, in float32) to the GPU (5 ms); pixel values agree to 1.4e-6.
- One forward pass scores every prompt: the same cost as one prompt (147 vs 146 ms a frame in float32), each prompt's logits within 1e-5 of a single-prompt pass.
- Float16 autocast: 27 ms a frame instead of 146. Compared with the 1.0.0 path on 64 frames each of three clips: presence agreed on every frame, confidence moved by at most 0.013, and confident boxes (score >=0.3) overlapped at IoU >=0.89 except 4 racket frames of one clip where two candidates were tied within 0.02 and the pick swapped (old 0.64 vs new 0.62-0.66). That pick was arbitrary under float32 too; Task 5 judges accuracy against labels. The version moved to 1.1.0 so references and attempts stay on one instrument.
- One decode instead of two (a 4K decode is 89 ms a frame on the A10 host).

Left on the table, measured: loading OWLv2 in a thread during decode and body saved only 2.7 s of 13.7 s (the GIL slows both sides). A 4K upload still spends most of its time decoding; the app exports anything above 1080p before upload.

## Labelling frames

`eval/frame-list.json` lists the frames to label (25 clips x 6): the 15 `test_vids/forehand` phone clips and 10 forehand reference clips. Clips are named by file stem plus a path relative to the repo root; no video is committed. To label a clip, open `devtools/label-frames/index.html` in Chrome from disk, load `eval/frame-list.json` and that clip's video file (the file stem selects the entry), click each point (racket butt AND tip, or Not visible) on each frame, click the ball centre and edge once, then Save (it refuses a visible ball with no calibration). Labels autosave to the browser's localStorage per clip and are restored on reload; the tool seeks to each frame's timestamp plus half a frame period, like the still renderer. `node devtools/label-frames/check-seek.mjs tracker/eval/frame-list.json <video>...` (Google Chrome + Playwright) proves the displayed frame matches `tracker.video.frames()`. Move the downloaded `<clip>.json` into `eval/labels/`. `ballRadius` is stored as a fraction of the clip's long edge.

Latest server verification: A10 deployed and live-verified on forehand-a8749840ad: 78/78 body frames, ball 10/78 and racket 74/78 at confidence >=0.5, tracker 1.0.0, 51.0 GPU seconds; parsed tracks and phase analysis succeeded (ready19, backswing40, contact47, finish51). Added libegl1/libgles2 required by MediaPipe, then recreated deployment to clear old containers. Temporary remote output deleted. Month metered usage $0.16069315, billed $0 at last read; $30 gross cap unchanged. Real contact accuracy and reference-band rebuilds remain pending.

Cost note: `track` runs on an A10, which is priced differently from the L4 it was first written for (L4 capacity blocked live verification). Every Modal call, including `call_track.py`, bills GPU time, and the budget policy in `docs/DEPLOYMENT.md` § Modal budget (hard US$30 monthly cap) applies. The one live forehand clip took 51.0 GPU seconds. Modal's pricing page (https://modal.com/pricing, read 2026-11-12) lists Nvidia A10 at $0.000306 per second (about $1.10 per hour), so that clip's GPU time was roughly $0.016; re-check the page before relying on the number.

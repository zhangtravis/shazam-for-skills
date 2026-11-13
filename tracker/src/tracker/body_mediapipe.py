"""MediaPipe Pose body tracking, ported from the deprecated extractor/extract_poses.py.

Same PoseLandmarker options and the same FrameLandmarks serialization rules
(an undetected frame carries no `image`/`world` keys), so the output is a drop-in
for the on-device extractor's. Differences: frames come from `tracker.video`
(display orientation, true presentation timestamps) and landmarks are quantized
to 4 decimals, matching what the store does - quantizing twice is a no-op.
"""

from collections.abc import Callable, Iterable
from pathlib import Path
from typing import Any

import mediapipe as mp
import numpy as np
from mediapipe.tasks import python as mp_python
from mediapipe.tasks.python import vision

from tracker.video import DecodedFrame, frames

LANDMARK_DECIMALS = 4
# The track is a single athlete; extractor default too.
NUM_POSES = 1

# Frames finished so far.
FramesDoneFn = Callable[[int], None]


def quantize(value: float) -> float:
    return round(float(value), LANDMARK_DECIMALS)


def _create_landmarker(model_path: Path) -> vision.PoseLandmarker:
    if not Path(model_path).exists():
        raise FileNotFoundError(f"pose model not found at {model_path} - run `npm run fetch-model`")
    options = vision.PoseLandmarkerOptions(
        base_options=mp_python.BaseOptions(model_asset_path=str(model_path)),
        running_mode=vision.RunningMode.VIDEO,
        num_poses=NUM_POSES,
    )
    return vision.PoseLandmarker.create_from_options(options)


def _serialize_frame(frame_idx: int, timestamp_ms: float, detection: Any) -> dict:
    entry: dict[str, Any] = {
        "frameIdx": frame_idx,
        "timestampMs": timestamp_ms,
        "detected": False,
    }
    if not detection.pose_landmarks:
        return entry
    entry["detected"] = True
    # Image landmarks carry visibility; world landmarks do not (pipeline's WorldLandmark is a 3-tuple).
    entry["image"] = [
        [quantize(lm.x), quantize(lm.y), quantize(lm.z), quantize(lm.visibility)]
        for lm in detection.pose_landmarks[0]
    ]
    entry["world"] = [
        [quantize(lm.x), quantize(lm.y), quantize(lm.z)] for lm in detection.pose_world_landmarks[0]
    ]
    return entry


def track_body(
    path: Path, model_path: Path, max_long_edge: int | None = None, on_frame: FramesDoneFn | None = None
) -> list[dict]:
    """One FrameLandmarks dict per decoded frame, in presentation order, decoding as it goes.

    `max_long_edge` caps the decode size (see tracker.video.frames); landmarks are
    normalized, so they do not depend on it.
    """
    return track_body_frames(frames(path, max_long_edge=max_long_edge), model_path, on_frame)


def track_body_frames(
    decoded: Iterable[DecodedFrame], model_path: Path, on_frame: FramesDoneFn | None = None
) -> list[dict]:
    """One FrameLandmarks dict per frame given, in order. `on_frame(n)` after the n-th frame."""
    landmarker = _create_landmarker(model_path)
    results: list[dict] = []
    last_mp_ts = -1
    try:
        for frame in decoded:
            # MediaPipe VIDEO mode demands strictly increasing integer ms. Very high
            # frame rates can round two frames to the same ms, so nudge forward;
            # the reported timestampMs stays the true presentation time.
            mp_ts = max(int(round(frame.timestamp_ms)), last_mp_ts + 1)
            last_mp_ts = mp_ts
            # MediaPipe assumes packed rows; a strided array reads as noise (see video.frames).
            image = mp.Image(image_format=mp.ImageFormat.SRGB, data=np.ascontiguousarray(frame.rgb))
            detection = landmarker.detect_for_video(image, mp_ts)
            results.append(_serialize_frame(frame.index, round(frame.timestamp_ms, 3), detection))
            if on_frame is not None:
                on_frame(len(results))
    finally:
        landmarker.close()
    return results

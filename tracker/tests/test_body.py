import json
import os
import statistics
from pathlib import Path

import numpy as np
import pytest

from tracker.body_mediapipe import quantize, track_body

from conftest import write_video

WORLD_MEDIAN_TOLERANCE_M = 0.03


def test_blank_video_has_no_detections(tmp_path, model_path):
    grey = np.full((240, 320, 3), 128, dtype=np.uint8)
    path = write_video(tmp_path / "blank.mkv", [grey] * 15, [i * 33 for i in range(15)])
    body = track_body(path, model_path)
    assert len(body) == 15
    for i, frame in enumerate(body):
        assert frame == {"frameIdx": i, "timestampMs": i * 33, "detected": False}


def test_missing_model_raises_with_actionable_message(tmp_path):
    grey = np.full((240, 320, 3), 128, dtype=np.uint8)
    path = write_video(tmp_path / "x.mp4", [grey] * 2, [0, 33])
    with pytest.raises(FileNotFoundError, match="fetch-model"):
        track_body(path, tmp_path / "missing.task")


def test_quantize_is_idempotent_and_four_decimals():
    value = 0.123456789
    once = quantize(value)
    assert once == 0.1235
    assert quantize(once) == once


CLIP_ENV = "TRACKER_REAL_CLIP"
LANDMARKS_ENV = "TRACKER_REAL_CLIP_LANDMARKS"
P90_TOLERANCE_M = 0.03


def _expected_frames(landmarks_path: Path) -> list[dict]:
    data = json.loads(landmarks_path.read_text())
    # Old extractor output uses `results`; newer extraction JSON uses `frames`.
    for key in ("results", "frames"):
        if key in data:
            return data[key]
    raise KeyError(f"{landmarks_path}: neither 'results' nor 'frames' present")


@pytest.mark.slow
def test_body_matches_extractor_on_a_real_clip(model_path):
    clip, landmarks = os.environ.get(CLIP_ENV), os.environ.get(LANDMARKS_ENV)
    if not clip or not landmarks:
        pytest.skip(f"set {CLIP_ENV} (video) and {LANDMARKS_ENV} (its existing extraction JSON) to run")
    expected = _expected_frames(Path(landmarks))
    actual = track_body(Path(clip), model_path)
    # Index-wise comparison is only meaningful when the clips line up exactly.
    assert len(actual) == len(expected)
    distances = []
    for exp, act in zip(expected, actual):
        if exp["detected"] and act["detected"]:
            e, a = np.array(exp["world"]), np.array(act["world"])
            distances.extend(np.linalg.norm(e - a, axis=1))
    assert distances, "no overlapping detected frames to compare"
    median, p90 = statistics.median(distances), float(np.percentile(distances, 90))
    print(f"frames={len(actual)} world median={median:.4f} m p90={p90:.4f} m")
    assert median < WORLD_MEDIAN_TOLERANCE_M
    assert p90 < P90_TOLERANCE_M


def test_mediapipe_always_gets_packed_rows_even_from_a_strided_frame(model_path, monkeypatch):
    """A frame whose rows are padded (a strided view) reads as noise to MediaPipe."""
    import tracker.body_mediapipe as module
    from tracker.video import DecodedFrame

    seen = []
    real_image = module.mp.Image

    def recording_image(*, image_format, data):
        seen.append(data.flags["C_CONTIGUOUS"])
        return real_image(image_format=image_format, data=data)

    monkeypatch.setattr(module.mp, "Image", recording_image)
    padded = np.zeros((64, 1088, 3), dtype=np.uint8)[:, :1080]  # rows of 3264 bytes, 3240 used
    assert not padded.flags["C_CONTIGUOUS"]
    module.track_body_frames([DecodedFrame(index=0, timestamp_ms=0.0, rgb=padded)], model_path)
    assert seen == [True]

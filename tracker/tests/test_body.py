import json
import statistics
from pathlib import Path

import numpy as np
import pytest

from tracker.body_mediapipe import quantize, track_body

from conftest import write_video

REPO_ROOT = Path(__file__).resolve().parents[2]
FIXTURE = REPO_ROOT / "pipeline" / "test" / "fixtures" / "real-clip-tennis-forehand-dimitrov-rep1.json"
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


def _find_clip() -> Path | None:
    inbox = REPO_ROOT / "scripts" / "reference-inbox"
    for pattern in ("*dimitrov*rep1*", "*dimitrov*"):
        for hit in inbox.rglob(pattern) if inbox.exists() else []:
            if hit.suffix.lower() in {".mp4", ".mov"}:
                return hit
    return None


@pytest.mark.slow
def test_body_matches_extractor_on_a_real_clip(model_path):
    clip = _find_clip()
    if clip is None or not FIXTURE.exists():
        pytest.skip("real tennis clip not present locally under scripts/reference-inbox")
    expected = json.loads(FIXTURE.read_text())["results"]
    actual = track_body(clip, model_path)
    distances = []
    for exp, act in zip(expected, actual):
        if exp["detected"] and act["detected"]:
            e, a = np.array(exp["world"]), np.array(act["world"])
            distances.extend(np.linalg.norm(e - a, axis=1))
    assert distances, "no overlapping detected frames to compare"
    assert statistics.median(distances) < WORLD_MEDIAN_TOLERANCE_M

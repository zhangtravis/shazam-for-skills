"""Tests for the MediaPipe pose extractor.

None of these need a clip with a person in it. That matters: a clip where the
model finds nothing is a real case (an empty gym, a framing mistake, a failed
Veo generation), and the pipeline downstream already distinguishes
`detected: false` from a crash. Accuracy against real footage is a separate
concern - see issue #12's acceptance criterion, which compares the six
ContractMetrics against the browser extractor's on the real-clip fixtures.
"""

import json
import subprocess
import sys
from pathlib import Path

import cv2
import numpy as np
import pytest

HERE = Path(__file__).resolve().parent
CLI = HERE / "extract_poses.py"

from extract_poses import DEFAULT_MODEL_PATH, extract_landmarks, frame_timestamp_ms, probe_video


@pytest.fixture
def blank_video(tmp_path):
    """A real mp4 with no person in it - 15 frames of flat grey at 30fps."""
    path = tmp_path / "blank.mp4"
    writer = cv2.VideoWriter(str(path), cv2.VideoWriter_fourcc(*"mp4v"), 30.0, (320, 240))
    assert writer.isOpened(), "could not open VideoWriter - is the mp4v codec available?"
    for i in range(15):
        writer.write(np.full((240, 320, 3), i * 8, dtype=np.uint8))
    writer.release()
    return path


def test_probe_video_reports_dimensions_fps_and_frame_count(blank_video):
    info = probe_video(blank_video)

    assert info.width == 320
    assert info.height == 240
    assert info.fps == pytest.approx(30.0)
    assert info.frame_count == 15


def test_frame_timestamps_are_sampled_at_a_fixed_rate():
    """extract.html computes `Math.round(frameIdx / fps * 1000)`. Matching it
    exactly is what makes the two extractors sample the same instants."""
    assert frame_timestamp_ms(0, 30.0) == 0
    assert frame_timestamp_ms(1, 30.0) == 33
    assert frame_timestamp_ms(116, 30.0) == 3867


def test_frame_timestamps_round_half_up_like_javascript():
    """Python's built-in `round` is half-to-EVEN; JavaScript's `Math.round` is
    half-UP. They disagree whenever frameIdx/fps*1000 lands exactly on .5,
    which 16fps does on every odd frame: round(62.5) is 62 in Python and 63 in
    JS. MediaPipe's VIDEO mode keys off these timestamps, so a 1ms skew is a
    real divergence between the two extractors, not a cosmetic one.
    """
    assert frame_timestamp_ms(1, 16.0) == 63
    assert frame_timestamp_ms(3, 16.0) == 188


@pytest.fixture
def model_path():
    if not DEFAULT_MODEL_PATH.exists():
        pytest.skip(f"model missing at {DEFAULT_MODEL_PATH} - run `npm run fetch-model`")
    return DEFAULT_MODEL_PATH


def test_extract_reports_video_metadata_alongside_results(blank_video, model_path):
    result = extract_landmarks(blank_video, model_path)

    assert result["width"] == 320
    assert result["height"] == 240
    assert result["fps"] == pytest.approx(30.0)
    assert result["frameCount"] == 15


def test_extract_emits_one_contiguous_entry_per_frame(blank_video, model_path):
    """A missing frame is worse than an undetected one: `pipeline/` indexes
    phases by position, so a gap silently shifts every later frame's identity.
    """
    result = extract_landmarks(blank_video, model_path)

    assert [entry["frameIdx"] for entry in result["results"]] == list(range(15))
    assert [entry["timestampMs"] for entry in result["results"]] == [
        frame_timestamp_ms(i, 30.0) for i in range(15)
    ]


def test_extract_reports_no_detection_on_a_clip_with_no_person(blank_video, model_path):
    """Flat grey frames contain no pose. Every frame must come back
    `detected: False` with no landmark keys - matching extract.html, which
    pushes `{frameIdx, timestampMs, detected: false}` and nothing else.
    """
    result = extract_landmarks(blank_video, model_path)

    assert all(entry["detected"] is False for entry in result["results"])
    assert all("image" not in entry for entry in result["results"])
    assert all("world" not in entry for entry in result["results"])


def test_cli_writes_json_to_stdout_and_diagnostics_to_stderr(blank_video, model_path):
    """The TypeScript caller parses stdout. Anything chatty on that stream
    corrupts the payload, so progress logging has to go to stderr.
    """
    proc = subprocess.run(
        [sys.executable, str(CLI), str(blank_video)],
        capture_output=True,
        text=True,
        check=True,
    )

    payload = json.loads(proc.stdout)
    assert payload["frameCount"] == 15
    assert len(payload["results"]) == 15


def test_cli_writes_to_a_file_when_given_out(blank_video, model_path, tmp_path):
    """A 4K attempt clip serializes to several MB of JSON. Node's execFile
    truncates at a 1MB stdout buffer by default and reports success, so the
    file path exists to make that failure impossible rather than tunable.
    """
    out_path = tmp_path / "landmarks.json"

    proc = subprocess.run(
        [sys.executable, str(CLI), str(blank_video), "--out", str(out_path)],
        capture_output=True,
        text=True,
        check=True,
    )

    assert proc.stdout.strip() == str(out_path)
    payload = json.loads(out_path.read_text())
    assert payload["frameCount"] == 15


def test_cli_fails_loudly_when_the_video_is_missing(model_path, tmp_path):
    proc = subprocess.run(
        [sys.executable, str(CLI), str(tmp_path / "nope.mp4")],
        capture_output=True,
        text=True,
    )

    assert proc.returncode != 0
    assert "nope.mp4" in proc.stderr

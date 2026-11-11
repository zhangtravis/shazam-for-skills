import numpy as np

from tracker.video import frames, probe

from conftest import write_video


def _grey(h: int, w: int) -> np.ndarray:
    return np.full((h, w, 3), 128, dtype=np.uint8)


def test_rotated_video_is_tracked_in_display_orientation(tmp_path):
    path = write_video(tmp_path / "rot.mp4", [_grey(240, 320)] * 3, [0, 33, 67], rotation_degrees=90)
    meta = probe(path)
    assert (meta.width, meta.height) == (240, 320)
    first = next(iter(frames(path)))
    assert first.rgb.shape == (320, 240, 3)


def test_rotation_direction_is_counter_clockwise():
    # Same convention as ffmpeg's autorotate: 90 means rotate 90 deg CCW, so a
    # marker in the top-left of the stored frame lands in the bottom-left.
    import tempfile
    from pathlib import Path

    stored = _grey(240, 320)
    stored[:60, :80] = (255, 0, 0)  # red top-left block
    with tempfile.TemporaryDirectory() as d:
        path = write_video(Path(d) / "dir.mp4", [stored] * 2, [0, 33], rotation_degrees=90)
        rgb = next(iter(frames(path))).rgb
    assert rgb.shape == (320, 240, 3)
    assert rgb[-30, 30, 0] > 180 and rgb[-30, 30, 1] < 90  # red at bottom-left
    assert rgb[30, 30, 0] < 180 or rgb[30, 30, 1] > 90  # not at top-left


def test_unrotated_video_keeps_stored_shape(tmp_path):
    path = write_video(tmp_path / "plain.mp4", [_grey(240, 320)] * 2, [0, 33])
    meta = probe(path)
    assert (meta.width, meta.height) == (320, 240)
    assert next(iter(frames(path))).rgb.shape == (240, 320, 3)


def test_timestamps_follow_presentation_time_on_vfr_video(tmp_path):
    pts = [0, 33, 50, 100]
    path = write_video(tmp_path / "vfr.mkv", [_grey(240, 320)] * 4, pts)
    decoded = list(frames(path))
    assert [f.timestamp_ms for f in decoded] == [0, 33, 50, 100]
    assert [f.index for f in decoded] == [0, 1, 2, 3]


def test_timestamps_are_rebased_so_the_first_is_zero(tmp_path):
    path = write_video(tmp_path / "offset.mkv", [_grey(240, 320)] * 3, [500, 533, 600])
    assert [f.timestamp_ms for f in frames(path)] == [0, 33, 100]


def test_probe_reports_frame_count_fps_and_duration(tmp_path):
    path = write_video(tmp_path / "meta.mp4", [_grey(240, 320)] * 30, [i * 1000 // 30 for i in range(30)])
    meta = probe(path)
    assert meta.frame_count == 30
    assert abs(meta.fps - 30) < 1
    assert meta.duration_ms > 0


def test_missing_file_raises_file_not_found(tmp_path):
    import pytest

    with pytest.raises(FileNotFoundError):
        probe(tmp_path / "nope.mp4")

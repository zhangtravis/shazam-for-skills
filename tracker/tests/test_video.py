import numpy as np
import pytest

from tracker.video import capped_size, frames, probe

from conftest import BLOCK, block_frame, bright_box, write_video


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
    with pytest.raises(FileNotFoundError):
        probe(tmp_path / "nope.mp4")


@pytest.mark.parametrize(
    ("size", "capped"),
    [
        ((3840, 2160), (1920, 1080)),  # 4K landscape
        ((2160, 3840), (1080, 1920)),  # 4K portrait
        ((4032, 3024), (1920, 1440)),  # 4:3 keeps its aspect ratio
        ((1921, 1081), (1920, 1080)),  # rounds, never exceeds the cap
        ((1920, 1080), (1920, 1080)),  # at the cap: untouched
        ((1280, 720), (1280, 720)),  # below the cap: untouched
    ],
)
def test_capped_size(size, capped):
    assert capped_size(*size, max_long_edge=1920) == capped
    assert capped_size(*size, max_long_edge=None) == size


def test_a_4k_clip_decodes_at_the_cap_with_everything_in_the_same_place(tmp_path):
    path = write_video(tmp_path / "4k.mp4", [block_frame(3840, 2160)] * 2, [0, 33])
    capped = list(frames(path, max_long_edge=1920))
    assert [f.rgb.shape for f in capped] == [(1080, 1920, 3)] * 2
    assert [f.timestamp_ms for f in capped] == [0, 33]
    # Normalized positions survive the resize to within a pixel of the small frame.
    assert bright_box(capped[0].rgb) == pytest.approx(BLOCK, abs=1 / 1080)
    # The source itself is unchanged: probe and an uncapped decode still see 4K.
    assert (probe(path).width, probe(path).height) == (3840, 2160)
    assert next(iter(frames(path))).rgb.shape == (2160, 3840, 3)


def test_the_cap_applies_to_the_upright_frame_of_a_rotated_clip(tmp_path):
    # Stored 3840x2160 with a 90 degree display matrix: upright it is 2160 wide, 3840 tall.
    path = write_video(tmp_path / "4k-portrait.mp4", [block_frame(3840, 2160)] * 2, [0, 33], rotation_degrees=90)
    upright = next(iter(frames(path, max_long_edge=1920))).rgb
    assert upright.shape == (1920, 1080, 3)
    full = next(iter(frames(path))).rgb
    assert bright_box(upright) == pytest.approx(bright_box(full), abs=1 / 1080)


def test_a_clip_within_the_cap_is_decoded_untouched(tmp_path):
    path = write_video(tmp_path / "small.mp4", [block_frame(320, 240)] * 2, [0, 33])
    for capped, plain in zip(frames(path, max_long_edge=1920), frames(path), strict=True):
        assert np.array_equal(capped.rgb, plain.rgb)


# A width whose RGB row (width x 3 bytes) is not a multiple of FFmpeg's row alignment:
# 1080 px portrait, the app's own export size, has 3240-byte rows padded to 3264.
UNALIGNED_WIDTH, UNALIGNED_HEIGHT = 1080, 64


@pytest.mark.parametrize("max_long_edge", [None, 1920])
def test_every_frame_is_c_contiguous_even_when_rows_are_padded(tmp_path, max_long_edge):
    """MediaPipe reads mp.Image data as packed rows: a strided view made it see noise.

    2026-11-13: an unrotated 1080x1920 clip came back `no_person` (1/171 frames
    detected; 171/171 once contiguous). Rotated clips were contiguous by accident.
    """
    grey = np.full((UNALIGNED_HEIGHT, UNALIGNED_WIDTH, 3), 128, dtype=np.uint8)
    path = write_video(tmp_path / "unaligned.mkv", [grey] * 2, [0, 33])
    decoded = list(frames(path, max_long_edge=max_long_edge))
    assert decoded and all(frame.rgb.flags["C_CONTIGUOUS"] for frame in decoded)
    assert decoded[0].rgb.shape == (UNALIGNED_HEIGHT, UNALIGNED_WIDTH, 3)

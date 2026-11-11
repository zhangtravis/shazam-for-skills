"""Tests for the accuracy report and the frame-list command (tracker.eval)."""

import gzip
import json

import numpy as np
import pytest

from conftest import write_video
from tracker.contract import ClipTracks
from tracker.eval import Calibration, Label, main, pick_frame_indices, score

WIDTH, HEIGHT, FRAMES = 1000, 500, 4
LEFT_SHOULDER, RIGHT_SHOULDER, LEFT_ELBOW, RIGHT_ELBOW = 11, 12, 13, 14
LEFT_WRIST, RIGHT_WRIST, LEFT_HIP, RIGHT_HIP = 15, 16, 23, 24
# Torso (shoulder midpoint -> hip midpoint) is 0.4 of image height = 200 px,
# so the wrist/elbow tolerance is 4% of that = 8 px.
TORSO_PX = 200.0
WRIST_TOLERANCE_PX = 0.04 * TORSO_PX
# Ball radius 0.01 of the 1000 px long edge = 10 px, so tolerance 15 px
# (the 6 px floor scaled to this clip is only 3.1 px).
CALIBRATION = Calibration(clip="c", ball_radius=0.01)


def _pose(wrist: tuple[float, float], visibility: float = 0.9) -> list[list[float]]:
    rows = [[0.5, 0.5, 0.0, visibility] for _ in range(33)]
    rows[LEFT_SHOULDER] = [0.4, 0.2, 0.0, 1.0]
    rows[RIGHT_SHOULDER] = [0.6, 0.2, 0.0, 1.0]
    rows[LEFT_HIP] = [0.4, 0.6, 0.0, 1.0]
    rows[RIGHT_HIP] = [0.6, 0.6, 0.0, 1.0]
    # Left side far from the labelled hand, right side is where the wrist is.
    rows[LEFT_WRIST] = [0.05, 0.9, 0.0, visibility]
    rows[LEFT_ELBOW] = [0.05, 0.8, 0.0, visibility]
    rows[RIGHT_WRIST] = [*wrist, 0.0, visibility]
    rows[RIGHT_ELBOW] = [wrist[0] - 0.1, wrist[1], 0.0, visibility]
    return rows


def _box_at(cx: float, cy: float, half: float = 0.01) -> dict:
    return {
        "box": [cx - half, cy - half, 2 * half, 2 * half],
        "center": [cx, cy],
        "confidence": 0.9,
    }


def _tracks(*, wrist=(0.7, 0.5), ball=None, racket=None, visibility=0.9) -> ClipTracks:
    body = [
        {
            "frameIdx": i,
            "timestampMs": i * 33.0,
            "detected": True,
            "image": _pose(wrist, visibility),
            "world": [[0.0, 0.0, 0.0] for _ in range(33)],
        }
        for i in range(FRAMES)
    ]
    objects = {}
    if ball is not None:
        objects["ball"] = ball
    if racket is not None:
        objects["racket"] = racket
    return ClipTracks.model_validate(
        {
            "formatVersion": 1,
            "trackerVersion": "t",
            "video": {"width": WIDTH, "height": HEIGHT, "fps": 30, "frameCount": FRAMES, "durationMs": 120},
            "body": body,
            "objects": objects,
        }
    )


def _label(frame: int, **points) -> Label:
    return Label(clip="c", frame_idx=frame, points=points)


def test_a_perfect_track_scores_one():
    ball = [_box_at(0.3, 0.4)] * FRAMES
    racket = [_box_at(0.6, 0.3, half=0.02)] * FRAMES
    tracks = _tracks(ball=ball, racket=racket)
    labels = [
        _label(
            i,
            ball=[0.3, 0.4],
            racketButt=[0.5, 0.3],
            racketTip=[0.7, 0.3],
            wrist=[0.7, 0.5],
            elbow=[0.6, 0.5],
        )
        for i in range(FRAMES)
    ]
    report = score({"c": tracks}, labels, {"c": CALIBRATION})
    for kind in ("ball", "racket", "wrist", "elbow"):
        result = report.kinds[kind]
        assert result.within_tolerance_rate == 1.0, kind
        assert result.coverage == 1.0, kind
        assert result.curve[0].precision == 1.0, kind


def test_a_point_just_outside_tolerance_misses():
    # Ball tolerance is 15 px = 0.015 of the 1000 px width.
    inside = _tracks(ball=[_box_at(0.3 + 0.014, 0.4)] * FRAMES)
    outside = _tracks(ball=[_box_at(0.3 + 0.016, 0.4)] * FRAMES)
    labels = [_label(0, ball=[0.3, 0.4])]
    assert score({"c": inside}, labels, {"c": CALIBRATION}).kinds["ball"].within_tolerance_rate == 1.0
    miss = score({"c": outside}, labels, {"c": CALIBRATION}).kinds["ball"]
    assert miss.within_tolerance_rate == 0.0
    assert miss.coverage == 1.0  # it was found, just in the wrong place


def test_wrist_tolerance_is_four_percent_of_torso_in_pixels():
    labels = [_label(0, wrist=[0.7, 0.5])]
    just_in = _tracks(wrist=(0.7 + (WRIST_TOLERANCE_PX - 1) / WIDTH, 0.5))
    just_out = _tracks(wrist=(0.7 + (WRIST_TOLERANCE_PX + 1) / WIDTH, 0.5))
    assert score({"c": just_in}, labels, {}).kinds["wrist"].within_tolerance_rate == 1.0
    assert score({"c": just_out}, labels, {}).kinds["wrist"].within_tolerance_rate == 0.0


def test_wrist_is_matched_to_the_nearer_tracked_side():
    # Label sits on the LEFT tracked wrist; the matched side is reported.
    report = score({"c": _tracks()}, [_label(0, wrist=[0.05, 0.9])], {})
    assert report.kinds["wrist"].within_tolerance_rate == 1.0
    assert report.kinds["wrist"].matched_sides == {"left": 1, "right": 0}


def test_ball_floor_scales_to_the_clips_long_edge():
    # A tiny radius makes 1.5 x radius smaller than the floor: 6 px * 1000/1920 = 3.125 px wins.
    tiny = {"c": Calibration(clip="c", ball_radius=0.0001)}
    labels = [_label(0, ball=[0.3, 0.4])]
    near = _tracks(ball=[_box_at(0.3 + 3.0 / WIDTH, 0.4)] * FRAMES)
    far = _tracks(ball=[_box_at(0.3 + 3.3 / WIDTH, 0.4)] * FRAMES)
    assert score({"c": near}, labels, tiny).kinds["ball"].within_tolerance_rate == 1.0
    assert score({"c": far}, labels, tiny).kinds["ball"].within_tolerance_rate == 0.0


def test_visible_ball_without_calibration_is_skipped_with_a_warning(caplog):
    tracks = _tracks(ball=[_box_at(0.3, 0.4)] * FRAMES)
    labels = [_label(0, ball=[0.3, 0.4]), _label(1, ball=[0.3, 0.4]), _label(2, ball=None)]
    with caplog.at_level("WARNING"):
        result = score({"c": tracks}, labels, {}).kinds["ball"]  # must not raise
    assert result.unscorable == 2
    assert result.visible == 0 and result.not_visible == 1
    assert sum("no ballRadius" in r.message for r in caplog.records) == 1  # once per clip


def test_not_visible_labels_count_against_a_confident_detection():
    tracks = _tracks(ball=[_box_at(0.3, 0.4), None, None, None])  # confident box on frame 0
    labels = [_label(0, ball=None), _label(1, ball=None)]
    result = score({"c": tracks}, labels, {}).kinds["ball"]
    assert result.curve[0].detections == 1
    assert result.curve[0].precision == 0.0  # the only detection was a false one
    assert result.false_detections == 1
    assert result.not_visible == 2


def test_a_missing_detection_where_not_visible_is_correct():
    tracks = _tracks(ball=[None] * FRAMES)
    result = score({"c": tracks}, [_label(0, ball=None)], {}).kinds["ball"]
    assert result.false_detections == 0
    assert result.curve[0].detections == 0
    assert result.curve[0].precision is None  # nothing drawn, nothing to be wrong about


def test_missed_visible_ball_lowers_coverage_not_precision():
    tracks = _tracks(ball=[_box_at(0.3, 0.4), None, None, None])
    labels = [_label(0, ball=[0.3, 0.4]), _label(1, ball=[0.3, 0.4])]
    result = score({"c": tracks}, labels, {"c": CALIBRATION}).kinds["ball"]
    assert result.coverage == 0.5
    assert result.within_tolerance_rate == 0.5
    assert result.curve[0].precision == 1.0


def test_precision_curve_is_monotone_in_threshold():
    def obs(cx, conf):
        return {**_box_at(cx, 0.4), "confidence": conf}

    # Confident detections are right, weak ones are wrong, so precision rises with the bar.
    ball = [obs(0.3, 0.95), obs(0.3, 0.8), obs(0.9, 0.3), obs(0.9, 0.1)]
    labels = [_label(i, ball=[0.3, 0.4]) for i in range(FRAMES)]
    curve = score({"c": _tracks(ball=ball)}, labels, {"c": CALIBRATION}).kinds["ball"].curve
    thresholds = [p.threshold for p in curve]
    assert thresholds == sorted(thresholds)
    detections = [p.detections for p in curve]
    assert detections == sorted(detections, reverse=True)  # raising the bar never adds detections
    precisions = [p.precision for p in curve if p.precision is not None]
    assert precisions == sorted(precisions)
    assert curve[0].precision == 0.5 and precisions[-1] == 1.0


def test_wrist_curve_uses_landmark_visibility_as_confidence():
    tracks = _tracks(visibility=0.4)
    curve = score({"c": tracks}, [_label(0, wrist=[0.7, 0.5])], {}).kinds["wrist"].curve
    by_threshold = {round(p.threshold, 2): p.detections for p in curve}
    assert by_threshold[0.4] == 1 and by_threshold[0.5] == 0


def test_a_click_on_the_handle_of_a_long_racket_box_misses():
    # The box is long and its centre sits near the handle end; the person clicked
    # butt and tip 200 px apart (tolerance 30 px) and their midpoint is 100 px
    # away from the box centre. Containment would have called this a hit.
    long_box = {"box": [0.1, 0.4, 0.4, 0.05], "center": [0.15, 0.425], "confidence": 0.9}
    tracks = _tracks(racket=[long_box] * FRAMES)
    labels = [_label(0, racketButt=[0.1, 0.425], racketTip=[0.3, 0.425])]
    result = score({"c": tracks}, labels, {}).kinds["racket"]
    assert result.within_tolerance_rate == 0.0
    assert result.coverage == 1.0
    assert result.curve[0].precision == 0.0


def test_racket_tolerance_is_fifteen_percent_of_the_labelled_length():
    # Butt/tip 200 px apart horizontally (0.2 of the 1000 px width): tolerance 30 px.
    labels = [_label(0, racketButt=[0.5, 0.3], racketTip=[0.7, 0.3])]
    midpoint_x = 0.6

    def racket_at_offset(px: float) -> ClipTracks:
        # Vertical offset exercises the separate width/height conversion: 1 y unit = 500 px.
        return _tracks(racket=[_box_at(midpoint_x, 0.3 + px / HEIGHT)] * FRAMES)

    assert score({"c": racket_at_offset(29)}, labels, {}).kinds["racket"].within_tolerance_rate == 1.0
    assert score({"c": racket_at_offset(31)}, labels, {}).kinds["racket"].within_tolerance_rate == 0.0


def test_racket_frame_missing_a_click_is_unscorable():
    tracks = _tracks(racket=[_box_at(0.6, 0.3)] * FRAMES)
    labels = [
        _label(0, racketButt=[0.5, 0.3], racketTip=None),  # tip not visible
        _label(1, racketButt=[0.5, 0.3]),  # tip never clicked
        _label(2, racketButt=[0.5, 0.3], racketTip=[0.7, 0.3]),
    ]
    result = score({"c": tracks}, labels, {}).kinds["racket"]
    assert result.unscorable == 2
    assert result.visible == 1 and result.within_tolerance_rate == 1.0


def test_label_for_a_clip_without_tracks_fails_loudly():
    with pytest.raises(ValueError, match="no tracks"):
        score({}, [_label(0, ball=None)], {})


def test_pick_frame_indices_spans_the_middle_ninety_percent():
    assert pick_frame_indices(101, 6) == [5, 23, 41, 59, 77, 95]
    assert len(pick_frame_indices(7, 6)) == 6


def test_frame_list_command_writes_ids_relative_paths_and_timestamps(tmp_path):
    root = tmp_path / "repo"
    clips_dir = root / "vids"
    clips_dir.mkdir(parents=True)
    frames = [np.full((16, 16, 3), i * 5, dtype=np.uint8) for i in range(30)]
    clip = write_video(clips_dir / "IMG_0001.MOV", frames, [i * 40 for i in range(30)])
    out = tmp_path / "frame-list.json"
    assert main(["frame-list", str(clip), "--root", str(root), "--out", str(out)]) == 0
    entry = json.loads(out.read_text())["clips"][0]
    assert entry["id"] == "IMG_0001"
    assert entry["path"] == "vids/IMG_0001.MOV"  # never an absolute path
    assert len(entry["frames"]) == 6
    idx = [f["frameIdx"] for f in entry["frames"]]
    assert idx == sorted(idx) and idx[0] >= 1 and idx[-1] <= 28
    assert entry["frames"][0]["timestampMs"] == pytest.approx(idx[0] * 40)
    assert entry["halfFrameMs"] == pytest.approx(20)  # half the 40 ms frame gap


def test_frame_list_rejects_a_clip_outside_the_root(tmp_path):
    clip = tmp_path / "a.mp4"
    clip.write_bytes(b"")
    with pytest.raises(ValueError, match="not under"):
        main(["frame-list", str(clip), "--root", str(tmp_path / "other"), "--out", str(tmp_path / "o.json")])


def test_report_command_reads_tracks_and_label_dirs(tmp_path, capsys):
    tracks_dir, labels_dir = tmp_path / "tracks", tmp_path / "labels"
    tracks_dir.mkdir()
    labels_dir.mkdir()
    tracks = _tracks(ball=[_box_at(0.3, 0.4)] * FRAMES)
    (tracks_dir / "c.json.gz").write_bytes(gzip.compress(tracks.model_dump_json(by_alias=True).encode()))
    (labels_dir / "c.json").write_text(
        json.dumps(
            {
                "calibration": {"clip": "c", "ballRadius": 0.01},
                "labels": [{"clip": "c", "frameIdx": 0, "points": {"ball": [0.3, 0.4]}}],
            }
        )
    )
    assert main([str(tracks_dir), str(labels_dir)]) == 0
    assert "ball" in capsys.readouterr().out

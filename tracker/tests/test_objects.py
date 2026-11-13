"""Object trackers: one interface, three adapters, exercised on CPU with fake models.

Each adapter takes its model as an injected callable (OWLv2 `detect`, SAM 3
`segment`, TrackNet `predict`), so these tests cover everything the adapter
itself does - batching, frame alignment, choosing a box, normalizing and
clamping it, the confidence floor - without torch, transformers or weights.
The real models run in the `gpu`-marked tests at the bottom.
"""

import importlib.util
import math
import os
import random
import subprocess
import sys
from pathlib import Path

import numpy as np
import pytest

from tracker.body_mediapipe import track_body
from tracker.contract import ObjectObservation
from tracker.objects import TRACKER_FOR_KIND, get_object_tracker
from tracker.objects.base import MIN_CONFIDENCE, ObjectTracker, best_box, observation_from_xyxy
from tracker.objects.owlv2 import Owlv2Tracker
from tracker.objects.sam3 import Sam3Tracker
from tracker.objects.tracknet import INPUT_HEIGHT, INPUT_WIDTH, TrackNetTracker
from tracker.thresholds import DRAW_CONFIDENCE
from tracker.video import DecodedFrame, frames

FRAME_WIDTH, FRAME_HEIGHT = 320, 240
FRAMES_PER_TRACKNET_INPUT = 3
CHANNELS_PER_FRAME = 3
KNOWN_TRACKERS = ("owlv2", "sam3", "tracknet")
# Both ends of the floor: just below it is dropped, exactly on it is kept.
BELOW_FLOOR = 0.04
ON_FLOOR = MIN_CONFIDENCE


def make_frames(count: int, width: int = FRAME_WIDTH, height: int = FRAME_HEIGHT) -> list[DecodedFrame]:
    """Frames whose red channel encodes their index, so a fake model can tell them apart."""
    clip = []
    for i in range(count):
        rgb = np.zeros((height, width, 3), dtype=np.uint8)
        rgb[..., 0] = i
        clip.append(DecodedFrame(index=i, timestamp_ms=i * 33.0, rgb=rgb))
    return clip


def frame_id(rgb: np.ndarray) -> int:
    return int(rgb[0, 0, 0])


def assert_valid_observation(obs: ObjectObservation) -> None:
    """What every non-None entry must satisfy, whichever tracker or model produced it."""
    x, y, w, h = obs.box
    cx, cy = obs.center
    assert 0.0 <= x and 0.0 <= y, obs
    assert x + w <= 1.0 and y + h <= 1.0, obs
    assert MIN_CONFIDENCE <= obs.confidence <= 1.0, obs
    assert x <= cx <= x + w and y <= cy <= y + h, obs


# ---- fakes: each returns the same pixel box at `score` on every frame ----


def owlv2_returning(box_px, score) -> Owlv2Tracker:
    def detect(images, prompts):
        return [
            [(np.array([box_px], dtype=np.float32), np.array([score], dtype=np.float32)) for _ in prompts]
            for _ in images
        ]

    return Owlv2Tracker(detect=detect)


def sam3_returning(box_px, score) -> Sam3Tracker:
    def segment(video, prompt):
        for idx in range(len(video)):
            yield idx, np.array([score], dtype=np.float32), np.array([box_px], dtype=np.float32)

    return Sam3Tracker(segment=segment)


def tracknet_returning(blob, peak) -> TrackNetTracker:
    """A heatmap blob at heatmap pixels (x0, y0, x1, y1) of the 512x288 network grid."""
    x0, y0, x1, y1 = blob

    def predict(batch):
        out = np.zeros((len(batch), FRAMES_PER_TRACKNET_INPUT, INPUT_HEIGHT, INPUT_WIDTH), dtype=np.float32)
        out[:, :, y0:y1, x0:x1] = peak
        return out

    return TrackNetTracker(predict=predict)


# A box well inside the frame, in both coordinate systems.
INSIDE_BOX_PX = (32.0, 48.0, 96.0, 120.0)  # 320x240 frame pixels
INSIDE_BLOB = (64, 72, 80, 96)  # 512x288 heatmap pixels


def each_tracker(score: float) -> dict[str, ObjectTracker]:
    return {
        "owlv2": owlv2_returning(INSIDE_BOX_PX, score),
        "sam3": sam3_returning(INSIDE_BOX_PX, score),
        "tracknet": tracknet_returning(INSIDE_BLOB, score),
    }


# ---- the four behaviours the brief names ----


@pytest.mark.parametrize("name", KNOWN_TRACKERS)
@pytest.mark.parametrize("count", [1, 2, 3, 7, 19])
def test_every_tracker_returns_one_entry_per_frame(name, count):
    tracker = each_tracker(0.9)[name]
    result = tracker.track(make_frames(count), "tennis ball")
    assert len(result) == count
    assert all(isinstance(entry, ObjectObservation) for entry in result)
    for entry in result:
        assert_valid_observation(entry)


@pytest.mark.parametrize("name", ["owlv2", "sam3"])
def test_low_confidence_detections_become_none(name):
    assert each_tracker(BELOW_FLOOR)[name].track(make_frames(4), "tennis ball") == [None] * 4
    kept = each_tracker(ON_FLOOR)[name].track(make_frames(4), "tennis ball")
    assert all(entry is not None and entry.confidence == pytest.approx(ON_FLOOR) for entry in kept)


def test_low_confidence_heatmaps_become_none():
    # TrackNet only reports blobs above its upstream heatmap threshold (0.5), so a
    # faint heatmap yields no ball at all, and a strong one reports its peak.
    assert tracknet_returning(INSIDE_BLOB, BELOW_FLOOR).track(make_frames(4), "") == [None] * 4
    kept = tracknet_returning(INSIDE_BLOB, 0.75).track(make_frames(4), "")
    assert all(entry is not None and entry.confidence == pytest.approx(0.75) for entry in kept)


@pytest.mark.parametrize("name", ["owlv2", "sam3"])
def test_boxes_are_normalized_and_clamped(name):
    # Spills off the left, right and bottom edges of a 320x240 frame.
    spilling = (-10.0, 180.0, 330.0, 250.0)
    trackers = {"owlv2": owlv2_returning(spilling, 0.9), "sam3": sam3_returning(spilling, 0.9)}
    (obs,) = trackers[name].track(make_frames(1), "tennis racket")
    x, y, w, h = obs.box
    assert (x, w) == (0.0, 1.0)
    assert y == pytest.approx(180 / 240)
    assert y + h <= 1.0
    assert h == pytest.approx(60 / 240)
    assert obs.center == pytest.approx((0.5, (180 / 240 + 1.0) / 2))


def test_tracknet_boxes_are_normalized_to_the_display_frame():
    # Heatmap pixels map onto the whole frame (the input resize ignores aspect ratio),
    # so normalizing divides by the heatmap size, not the frame's.
    (obs,) = tracknet_returning((256, 144, 264, 150), 0.9).track(make_frames(1, 1280, 720), "")
    assert obs.box == pytest.approx((0.5, 0.5, 8 / INPUT_WIDTH, 6 / INPUT_HEIGHT))
    assert obs.center == pytest.approx((260 / INPUT_WIDTH, 147 / INPUT_HEIGHT))
    # A blob touching the bottom-right corner stays wholly inside the image.
    (edge,) = tracknet_returning((500, 280, INPUT_WIDTH, INPUT_HEIGHT), 0.9).track(make_frames(1), "")
    x, y, w, h = edge.box
    assert x + w <= 1.0 and y + h <= 1.0
    assert x + w == pytest.approx(1.0) and y + h == pytest.approx(1.0)


def test_unknown_tracker_name_lists_known_ones():
    with pytest.raises(KeyError) as err:
        get_object_tracker("yolo")
    message = str(err.value)
    assert "yolo" in message
    for name in KNOWN_TRACKERS:
        assert name in message


# ---- registry and provisional defaults ----


@pytest.mark.parametrize("name", KNOWN_TRACKERS)
def test_registry_builds_each_tracker_by_name_without_loading_a_model(name):
    tracker = get_object_tracker(name)
    assert tracker.name == name
    assert isinstance(tracker, ObjectTracker)


def test_registry_reuses_one_instance_so_weights_load_once_per_process():
    assert get_object_tracker("owlv2") is get_object_tracker("owlv2")


def test_every_kind_maps_to_a_registered_tracker():
    assert {"default", "ball"} <= TRACKER_FOR_KIND.keys()
    for name in TRACKER_FOR_KIND.values():
        assert get_object_tracker(name).name == name


def test_draw_confidence_sits_between_the_floor_and_one():
    assert {"ball", "racket", "body"} <= DRAW_CONFIDENCE.keys()
    for value in DRAW_CONFIDENCE.values():
        assert MIN_CONFIDENCE < value <= 1.0


# ---- shared box helpers ----


def test_random_boxes_always_land_wholly_inside_the_image():
    # The TS contract rejects x + w > 1; float rounding must never produce one.
    rng = random.Random(20261111)
    for _ in range(5000):
        x0, x1 = sorted(rng.uniform(-0.5, 1.5) for _ in range(2))
        y0, y1 = sorted(rng.uniform(-0.5, 1.5) for _ in range(2))
        obs = observation_from_xyxy(x0, y0, x1, y1, 0.5)
        if obs is None:
            continue
        assert obs.box[2] > 0 and obs.box[3] > 0
        assert_valid_observation(obs)


def test_a_box_wholly_outside_the_image_is_not_an_observation():
    assert observation_from_xyxy(1.2, 0.2, 1.4, 0.4, 0.9) is None
    assert observation_from_xyxy(0.2, -0.4, 0.4, -0.1, 0.9) is None


@pytest.mark.parametrize("confidence", [math.nan, -0.1, 1.1])
def test_an_impossible_confidence_fails_loudly(confidence):
    with pytest.raises(ValueError, match="confidence"):
        observation_from_xyxy(0.1, 0.1, 0.2, 0.2, confidence)


def test_an_inverted_or_non_finite_box_fails_loudly():
    with pytest.raises(ValueError, match="inverted"):
        observation_from_xyxy(0.5, 0.1, 0.2, 0.2, 0.9)
    with pytest.raises(ValueError, match="finite"):
        observation_from_xyxy(0.1, math.nan, 0.2, 0.2, 0.9)


def test_best_box_picks_the_highest_score_and_normalizes_it():
    boxes = np.array([[0, 0, 32, 24], [160, 120, 320, 240]], dtype=np.float32)
    obs = best_box(boxes, np.array([0.3, 0.8], dtype=np.float32), FRAME_WIDTH, FRAME_HEIGHT)
    assert obs.box == pytest.approx((0.5, 0.5, 0.5, 0.5))
    assert obs.confidence == pytest.approx(0.8)
    assert best_box(np.zeros((0, 4)), np.zeros((0,)), FRAME_WIDTH, FRAME_HEIGHT) is None


def test_best_box_rejects_mismatched_shapes():
    with pytest.raises(ValueError, match="boxes"):
        best_box(np.zeros((2, 4)), np.zeros((3,)), FRAME_WIDTH, FRAME_HEIGHT)


# ---- OWLv2 ----


def test_owlv2_batches_frames_and_keeps_each_detection_with_its_frame():
    seen_batches = []

    def detect(images, prompts):
        seen_batches.append((len(images), list(prompts)))
        # Box x encodes which frame the detector saw.
        return [
            [(np.array([[frame_id(img), 0, frame_id(img) + 10, 10]], dtype=np.float32), np.array([0.9]))]
            for img in images
        ]

    result = Owlv2Tracker(detect=detect, batch_size=8).track(make_frames(19), "tennis ball")
    assert [size for size, _ in seen_batches] == [8, 8, 3]
    assert all(prompts == ["tennis ball"] for _, prompts in seen_batches)
    for i, obs in enumerate(result):
        assert obs.box[0] == pytest.approx(i / FRAME_WIDTH)


def test_owlv2_scores_every_prompt_in_one_pass_and_keeps_each_track_with_its_prompt():
    calls = []

    def detect(images, prompts):
        calls.append(list(prompts))
        # The ball sits at x = frame id, the racket at x = 100 + frame id.
        return [
            [
                (np.array([[frame_id(img), 0, frame_id(img) + 4, 4]], dtype=np.float32), np.array([0.6])),
                (np.array([[100 + frame_id(img), 0, 120 + frame_id(img), 40]], dtype=np.float32), np.array([0.8])),
            ]
            for img in images
        ]

    ball, racket = Owlv2Tracker(detect=detect, batch_size=4).track_prompts(make_frames(6), ["tennis ball", "tennis racket"])
    assert calls == [["tennis ball", "tennis racket"]] * 2  # one call per batch, never one per prompt
    assert [obs.box[0] for obs in ball] == pytest.approx([i / FRAME_WIDTH for i in range(6)])
    assert [obs.box[0] for obs in racket] == pytest.approx([(100 + i) / FRAME_WIDTH for i in range(6)])
    assert [obs.confidence for obs in ball] == pytest.approx([0.6] * 6)
    assert [obs.confidence for obs in racket] == pytest.approx([0.8] * 6)


def test_owlv2_reports_frames_done_after_each_batch():
    done = []
    tracker = owlv2_returning(INSIDE_BOX_PX, 0.9)
    tracker._batch_size = 8
    tracker.track_prompts(make_frames(19), ["tennis ball"], on_frames_done=done.append)
    assert done == [8, 16, 19]


def test_owlv2_with_no_frames_returns_one_empty_track_per_prompt_without_loading():
    assert Owlv2Tracker().track_prompts([], ["tennis ball", "tennis racket"]) == [[], []]


def test_owlv2_needs_a_prompt():
    with pytest.raises(ValueError, match="at least one prompt"):
        owlv2_returning(INSIDE_BOX_PX, 0.9).track_prompts(make_frames(1), [])


def test_owlv2_picks_the_highest_scoring_box_per_frame():
    def detect(images, prompts):
        boxes = np.array([[0, 0, 10, 10], [100, 100, 140, 140], [200, 0, 210, 10]], dtype=np.float32)
        return [[(boxes, np.array([0.2, 0.7, 0.4], dtype=np.float32))] for _ in images]

    (obs,) = Owlv2Tracker(detect=detect).track(make_frames(1), "tennis racket")
    assert obs.box[:2] == pytest.approx((100 / FRAME_WIDTH, 100 / FRAME_HEIGHT))
    assert obs.confidence == pytest.approx(0.7)


def test_owlv2_frame_with_no_boxes_is_none():
    def detect(images, prompts):
        return [[(np.zeros((0, 4), dtype=np.float32), np.zeros((0,), dtype=np.float32))] for _ in images]

    assert Owlv2Tracker(detect=detect).track(make_frames(3), "tennis ball") == [None] * 3


def test_owlv2_detector_returning_the_wrong_count_fails_loudly():
    with pytest.raises(RuntimeError, match="detections"):
        Owlv2Tracker(detect=lambda images, prompts: []).track(make_frames(2), "tennis ball")


def test_owlv2_detector_returning_the_wrong_prompt_count_fails_loudly():
    def detect(images, prompts):
        return [[] for _ in images]

    with pytest.raises(RuntimeError, match="2 prompts"):
        Owlv2Tracker(detect=detect).track_prompts(make_frames(2), ["tennis ball", "tennis racket"])


def test_split_by_prompt_keeps_a_box_in_every_prompt_it_scores_for():
    """The real post-processing, on logits where one box is both "racket" (high) and "ball" (lower).

    Post-processed on both prompts at once, that box would be labelled racket only and
    the ball track would lose it; split per prompt, the ball track keeps it at its own score.
    """
    torch = pytest.importorskip("torch", reason="needs the gpu extra: uv pip install -e '.[gpu]'")
    from transformers import Owlv2ImageProcessor

    from tracker.objects.owlv2 import _Outputs, split_by_prompt

    processor = Owlv2ImageProcessor()

    def post_process(logits, boxes, sizes):
        return processor.post_process_object_detection(outputs=_Outputs(logits, boxes), threshold=MIN_CONFIDENCE, target_sizes=sizes)

    def logit(p: float) -> float:
        return math.log(p / (1 - p))

    # One image, two candidate boxes (cx, cy, w, h relative to the padded square), two prompts.
    logits = torch.tensor([[[logit(0.4), logit(0.6)], [logit(0.01), logit(0.02)]]])
    pred_boxes = torch.tensor([[[0.25, 0.25, 0.1, 0.1], [0.75, 0.75, 0.1, 0.1]]])
    ((ball, racket),) = split_by_prompt(logits, pred_boxes, [(200, 100)], post_process)

    ball_boxes, ball_scores = ball
    assert ball_scores == pytest.approx([0.4], abs=1e-6)  # kept, at the ball score, not dropped
    racket_boxes, racket_scores = racket
    assert racket_scores == pytest.approx([0.6], abs=1e-6)
    # Boxes scale by max(h, w) = 200 from the top-left: centre (50, 50), 20 px wide.
    assert ball_boxes[0] == pytest.approx([40, 40, 60, 60], abs=1e-4)
    assert racket_boxes[0] == pytest.approx([40, 40, 60, 60], abs=1e-4)


# ---- SAM 3 ----


def test_sam3_prompts_once_and_places_outputs_by_frame_index():
    calls = []

    def segment(video, prompt):
        calls.append((video.shape, prompt))
        # Out of order on purpose: the adapter must index by frame, not by arrival.
        for idx in reversed(range(len(video))):
            yield idx, np.array([0.9]), np.array([[idx, 0, idx + 10, 10]], dtype=np.float32)

    result = Sam3Tracker(segment=segment).track(make_frames(5), "tennis racket")
    assert calls == [((5, FRAME_HEIGHT, FRAME_WIDTH, 3), "tennis racket")]
    for i, obs in enumerate(result):
        assert obs.box[0] == pytest.approx(i / FRAME_WIDTH)


def test_sam3_picks_the_highest_scoring_object_per_frame():
    def segment(video, prompt):
        boxes = np.array([[0, 0, 10, 10], [100, 100, 140, 140]], dtype=np.float32)
        for idx in range(len(video)):
            yield idx, np.array([0.6, 0.95]), boxes

    (obs,) = Sam3Tracker(segment=segment).track(make_frames(1), "tennis ball")
    assert obs.confidence == pytest.approx(0.95)
    assert obs.box[:2] == pytest.approx((100 / FRAME_WIDTH, 100 / FRAME_HEIGHT))


def test_sam3_frame_with_no_objects_is_none():
    def segment(video, prompt):
        for idx in range(len(video)):
            yield idx, np.zeros((0,)), np.zeros((0, 4))

    assert Sam3Tracker(segment=segment).track(make_frames(3), "tennis ball") == [None] * 3


def test_sam3_propagation_that_skips_a_frame_fails_loudly():
    def segment(video, prompt):
        for idx in range(len(video) - 1):
            yield idx, np.array([0.9]), np.array([[0, 0, 10, 10]], dtype=np.float32)

    with pytest.raises(RuntimeError, match="frame 3"):
        Sam3Tracker(segment=segment).track(make_frames(4), "tennis ball")


def test_sam3_frame_index_out_of_range_fails_loudly():
    def segment(video, prompt):
        yield len(video), np.array([0.9]), np.array([[0, 0, 10, 10]], dtype=np.float32)

    with pytest.raises(RuntimeError, match="out of range"):
        Sam3Tracker(segment=segment).track(make_frames(2), "tennis ball")


# ---- TrackNet ----


def _identity_predict(calls):
    """Fake TrackNet whose heatmap blob x position encodes the input frame's index."""

    def predict(batch):
        calls.append(batch)
        out = np.zeros((len(batch), FRAMES_PER_TRACKNET_INPUT, INPUT_HEIGHT, INPUT_WIDTH), dtype=np.float32)
        for k in range(len(batch)):
            for position in range(FRAMES_PER_TRACKNET_INPUT):
                red = batch[k, position * CHANNELS_PER_FRAME, 0, 0]
                idx = int(round(red * 255))
                out[k, position, 10:14, 4 * idx : 4 * idx + 3] = 0.9
        return out

    return predict


@pytest.mark.parametrize("count", [1, 2, 3, 7, 19])
def test_tracknet_assigns_each_heatmap_to_its_own_frame(count):
    calls = []
    result = TrackNetTracker(predict=_identity_predict(calls)).track(make_frames(count), "ignored")
    assert len(result) == count
    for i, obs in enumerate(result):
        assert obs.box[0] == pytest.approx(4 * i / INPUT_WIDTH)


def test_tracknet_feeds_three_consecutive_rgb_frames_at_network_size():
    calls = []
    clip = make_frames(6, 1280, 720)
    clip[4].rgb[..., 1] = 200  # green only in frame 4
    TrackNetTracker(predict=_identity_predict(calls)).track(clip, "ignored")
    (batch,) = calls
    assert batch.shape == (2, FRAMES_PER_TRACKNET_INPUT * CHANNELS_PER_FRAME, INPUT_HEIGHT, INPUT_WIDTH)
    assert batch.dtype == np.float32
    # Second input holds frames 3, 4, 5 as R,G,B planes, scaled to [0, 1].
    assert batch[1, :, 0, 0] == pytest.approx([3 / 255, 0, 0, 4 / 255, 200 / 255, 0, 5 / 255, 0, 0])


def test_tracknet_batches_inputs_to_bound_memory():
    calls = []
    TrackNetTracker(predict=_identity_predict(calls), batch_size=4).track(make_frames(30), "ignored")
    assert [len(batch) for batch in calls] == [4, 4, 2]


def test_tracknet_ignores_the_prompt():
    tracker = tracknet_returning(INSIDE_BLOB, 0.9)
    assert tracker.track(make_frames(3), "tennis ball") == tracker.track(make_frames(3), "anything else")


def test_tracknet_keeps_the_largest_blob_as_upstream_does():
    def predict(batch):
        out = np.zeros((len(batch), FRAMES_PER_TRACKNET_INPUT, INPUT_HEIGHT, INPUT_WIDTH), dtype=np.float32)
        out[:, :, 10:12, 10:12] = 0.99  # small, brighter
        out[:, :, 100:110, 200:210] = 0.7  # larger
        return out

    (obs,) = TrackNetTracker(predict=predict).track(make_frames(1), "")
    assert obs.box[:2] == pytest.approx((200 / INPUT_WIDTH, 100 / INPUT_HEIGHT))
    assert obs.confidence == pytest.approx(0.7)


def test_tracknet_model_with_the_wrong_output_shape_fails_loudly():
    def predict(batch):
        return np.zeros((len(batch), 1, INPUT_HEIGHT, INPUT_WIDTH), dtype=np.float32)

    with pytest.raises(ValueError, match="heatmaps"):
        TrackNetTracker(predict=predict).track(make_frames(3), "")


# ---- shared adapter behaviour ----


@pytest.mark.parametrize("name", KNOWN_TRACKERS)
def test_an_empty_clip_yields_an_empty_track(name):
    assert get_object_tracker(name).track([], "tennis ball") == []


WEIGHTS_ENV = {"owlv2": "OWLV2_CHECKPOINT", "sam3": "SAM3_CHECKPOINT", "tracknet": "TRACKNET_WEIGHTS"}
ADAPTERS = {"owlv2": Owlv2Tracker, "sam3": Sam3Tracker, "tracknet": TrackNetTracker}


@pytest.mark.parametrize("name", KNOWN_TRACKERS)
def test_unset_weights_location_fails_loudly_naming_the_variable(name, monkeypatch):
    monkeypatch.delenv(WEIGHTS_ENV[name], raising=False)
    with pytest.raises(FileNotFoundError, match=WEIGHTS_ENV[name]):
        ADAPTERS[name]().track(make_frames(3), "tennis ball")


@pytest.mark.parametrize("name", KNOWN_TRACKERS)
def test_missing_weights_path_fails_loudly_naming_the_path(name, monkeypatch, tmp_path):
    missing = tmp_path / "not-there"
    monkeypatch.setenv(WEIGHTS_ENV[name], str(missing))
    with pytest.raises(FileNotFoundError, match="not-there"):
        ADAPTERS[name]().track(make_frames(3), "tennis ball")


@pytest.mark.parametrize("name", KNOWN_TRACKERS)
def test_missing_gpu_extra_says_how_to_install_it(name, monkeypatch, tmp_path):
    if importlib.util.find_spec("torch") is not None:
        pytest.skip("the gpu extra is installed here, so the import succeeds")
    weights = tmp_path / "weights.keras"
    weights.write_bytes(b"")
    monkeypatch.setenv(WEIGHTS_ENV[name], str(weights if name == "tracknet" else tmp_path))
    with pytest.raises(ImportError, match=r"\.\[gpu\]"):
        ADAPTERS[name]().track(make_frames(3), "tennis ball")


def test_heavy_libraries_stay_out_of_the_cpu_import_path():
    probe = (
        "import sys, tracker.objects, tracker.objects.owlv2, tracker.objects.sam3, tracker.objects.tracknet;"
        "heavy = sorted(m for m in ('torch', 'transformers', 'keras', 'tensorflow') if m in sys.modules);"
        "print(','.join(heavy))"
    )
    out = subprocess.run([sys.executable, "-c", probe], capture_output=True, text=True, check=True)
    assert out.stdout.strip() == ""


# ---- real models (opt-in: `uv run pytest -m gpu`) ----

CLIP_ENV = "TRACKER_REAL_CLIP"
REAL_CLIP_SECONDS_MS = 2000.0


def _two_seconds_of_real_clip() -> list[DecodedFrame]:
    clip = os.environ.get(CLIP_ENV)
    if not clip:
        pytest.skip(f"set {CLIP_ENV} to a real forehand clip to run")
    picked = []
    for frame in frames(Path(clip)):
        if frame.timestamp_ms >= REAL_CLIP_SECONDS_MS:
            break
        picked.append(frame)
    return picked


@pytest.mark.gpu
@pytest.mark.parametrize(("name", "prompt"), [("owlv2", "tennis ball"), ("sam3", "tennis ball"), ("tracknet", "")])
def test_real_model_runs_on_two_seconds_of_a_real_clip(name, prompt):
    pytest.importorskip("torch", reason="needs the gpu extra: uv pip install -e '.[gpu]'")
    if not os.environ.get(WEIGHTS_ENV[name]):
        pytest.skip(f"set {WEIGHTS_ENV[name]} to the {name} weights to run")
    clip = _two_seconds_of_real_clip()
    result = ADAPTERS[name]().track(clip, prompt)
    assert len(result) == len(clip)
    seen = [obs for obs in result if obs is not None]
    for obs in seen:
        assert_valid_observation(obs)
    print(f"{name}: {len(seen)}/{len(result)} frames with a detection")


# MediaPipe Pose landmark indices (image landmarks are normalized to the frame, like our boxes).
LEFT_SHOULDER, RIGHT_SHOULDER, LEFT_WRIST, RIGHT_WRIST, LEFT_HIP, RIGHT_HIP = 11, 12, 15, 16, 23, 24
RACKET_CONFIDENCE = 0.3
# Every 5th frame still spans the whole swing and keeps a CPU run near three minutes.
RACKET_FRAME_STRIDE = 5
MIN_RACKET_FRAMES = 20  # below this the fraction says nothing
# Racket-box centre to the NEARER wrist, in torso lengths (shoulder midpoint to hip
# midpoint, so the bound holds at any zoom). A racket is always in a hand, so its
# centre sits about half a racket from one wrist; using the nearer wrist needs no
# handedness and holds while the off hand cradles the throat. Measured 2026-11-11 on
# fh-dimitrov.mp4 (1280x720, 114 confident frames): median 0.37, p90 0.70, max 0.81,
# 100% within 1.0. With y scaled by the frame height instead of max(h, w), the
# padding bug this guards against, only 59% are within 1.0.
WRIST_DISTANCE_TORSOS = 1.0
MIN_FRACTION_NEAR_WRIST = 0.9


@pytest.mark.gpu
def test_owlv2_racket_box_sits_at_a_wrist_on_a_real_clip(model_path):
    """Boxes land on the right pixels: checked against an independent model (MediaPipe body)."""
    pytest.importorskip("torch", reason="needs the gpu extra: uv pip install -e '.[gpu]'")
    if not os.environ.get(WEIGHTS_ENV["owlv2"]):
        pytest.skip(f"set {WEIGHTS_ENV['owlv2']} to the owlv2 weights to run")
    clip = os.environ.get(CLIP_ENV)
    if not clip:
        pytest.skip(f"set {CLIP_ENV} to a real forehand clip to run")

    body = track_body(Path(clip), model_path)
    sampled = [frame for frame in frames(Path(clip)) if frame.index % RACKET_FRAME_STRIDE == 0]
    height, width = sampled[0].rgb.shape[:2]
    rackets = Owlv2Tracker().track(sampled, "tennis racket")

    def pixels(point) -> np.ndarray:
        return np.array([point[0] * width, point[1] * height])

    confident = [
        (pixels(obs.center), body[frame.index]["image"])
        for frame, obs in zip(sampled, rackets, strict=True)
        if obs is not None and obs.confidence >= RACKET_CONFIDENCE and body[frame.index]["detected"]
    ]
    assert len(confident) >= MIN_RACKET_FRAMES, f"only {len(confident)} frames with a confident racket"

    def torsos_to_wrist(centre, landmarks, wrist) -> float:
        shoulders = (pixels(landmarks[LEFT_SHOULDER]) + pixels(landmarks[RIGHT_SHOULDER])) / 2
        hips = (pixels(landmarks[LEFT_HIP]) + pixels(landmarks[RIGHT_HIP])) / 2
        return float(np.linalg.norm(centre - pixels(landmarks[wrist])) / np.linalg.norm(shoulders - hips))

    per_wrist = {
        side: np.array([torsos_to_wrist(c, lm, wrist) for c, lm in confident])
        for side, wrist in (("left", LEFT_WRIST), ("right", RIGHT_WRIST))
    }
    nearer = np.minimum(per_wrist["left"], per_wrist["right"])
    fraction = float(np.mean(nearer <= WRIST_DISTANCE_TORSOS))
    print(
        f"racket vs nearer wrist on {len(confident)} frames: median {np.median(nearer):.2f} "
        f"p90 {np.percentile(nearer, 90):.2f} max {nearer.max():.2f} torso lengths; "
        f"{fraction:.0%} within {WRIST_DISTANCE_TORSOS} "
        + " ".join(f"({s} only {np.mean(d <= WRIST_DISTANCE_TORSOS):.0%})" for s, d in per_wrist.items())
    )
    assert fraction >= MIN_FRACTION_NEAR_WRIST

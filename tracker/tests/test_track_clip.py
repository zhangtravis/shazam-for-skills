from pathlib import Path

import numpy as np
import pytest
from pydantic import ValidationError

from tracker import TRACKER_VERSION
from tracker.contract import ClipTracks, ObjectObservation
from tracker.objects import TRACKER_FOR_KIND
from tracker.objects.owlv2 import Owlv2Tracker
from tracker.track_clip import (
    CONTAINER_MEMORY_BYTES,
    DECODED_FRAMES_BUDGET_BYTES,
    MAX_TRACKING_LONG_EDGE,
    POSE_MODEL_ENV,
    ObjectSpec,
    TrackingError,
    estimated_decoded_bytes,
    pose_model_path,
    track_clip,
    tracker_name_for,
)

from conftest import BLOCK, TRACKER_ROOT, block_frame, bright_box, write_video

FRAME_COUNT = 5
SEEN = ObjectObservation(box=(0.1, 0.2, 0.3, 0.4), center=(0.25, 0.4), confidence=0.9)


class FakeTracker:
    """Sees the object on even frames only, and records what it was asked."""

    name = "fake"

    def __init__(self) -> None:
        self.calls: list[tuple[int, str]] = []

    def track(self, frames, prompt):
        self.calls.append((len(frames), prompt))
        return [SEEN if frame.index % 2 == 0 else None for frame in frames]


def grey_clip(tmp_path: Path, count: int = FRAME_COUNT) -> Path:
    grey = np.full((240, 320, 3), 128, dtype=np.uint8)
    return write_video(tmp_path / "clip.mkv", [grey] * count, [i * 33 for i in range(count)])


def test_track_clip_with_fake_trackers_produces_cliptracks_that_validate(tmp_path, model_path):
    fake = FakeTracker()
    asked_for: list[str] = []

    def get_tracker(name):
        asked_for.append(name)
        return fake

    objects = [ObjectSpec(name="ball", prompt="tennis ball"), ObjectSpec(name="racket", prompt="tennis racket")]
    tracks = track_clip(grey_clip(tmp_path), objects, pose_model=model_path, get_tracker=get_tracker)

    # What the API will parse: the camelCase dump must validate on its own.
    reparsed = ClipTracks.model_validate_json(tracks.model_dump_json(by_alias=True))
    assert reparsed.tracker_version == TRACKER_VERSION
    assert reparsed.video.frame_count == FRAME_COUNT == len(reparsed.body)
    assert (reparsed.video.width, reparsed.video.height) == (320, 240)
    assert set(reparsed.objects) == {"ball", "racket"}
    for track in reparsed.objects.values():
        assert len(track) == FRAME_COUNT  # one entry per frame per object
        assert [entry is not None for entry in track] == [True, False, True, False, True]
    assert fake.calls == [(FRAME_COUNT, "tennis ball"), (FRAME_COUNT, "tennis racket")]
    # Both kinds resolve through TRACKER_FOR_KIND (provisional: OWLv2 for everything),
    # and a tracker serving two kinds is built once.
    assert [tracker_name_for("ball"), tracker_name_for("racket")] == ["owlv2", "owlv2"]
    assert asked_for == ["owlv2"]


class FakeMultiPromptTracker:
    """Scores every prompt per call; the ball is seen on even frames, the racket on odd ones."""

    name = "multi"

    def __init__(self):
        self.calls: list[tuple[int, list[str]]] = []

    def track(self, frames, prompt):
        return self.track_prompts(frames, [prompt])[0]

    def track_prompts(self, frames, prompts, on_frames_done=None):
        self.calls.append((len(frames), list(prompts)))
        if on_frames_done is not None:
            on_frames_done(len(frames))
        parity = {"tennis ball": 0, "tennis racket": 1}
        return [[SEEN if frame.index % 2 == parity[prompt] else None for frame in frames] for prompt in prompts]


def test_objects_sharing_a_multi_prompt_tracker_are_tracked_in_one_pass(tmp_path, model_path):
    multi = FakeMultiPromptTracker()
    objects = [ObjectSpec(name="ball", prompt="tennis ball"), ObjectSpec(name="racket", prompt="tennis racket")]
    tracks = track_clip(grey_clip(tmp_path), objects, pose_model=model_path, get_tracker=lambda name: multi)

    assert multi.calls == [(FRAME_COUNT, ["tennis ball", "tennis racket"])]
    # Each object keeps its own track, not its neighbour's.
    assert [entry is not None for entry in tracks.objects["ball"]] == [True, False, True, False, True]
    assert [entry is not None for entry in tracks.objects["racket"]] == [False, True, False, True, False]


def test_with_objects_the_clip_is_decoded_once_and_shared(tmp_path, model_path, monkeypatch):
    import tracker.body_mediapipe
    import tracker.track_clip as module

    decodes = []
    real_frames = module.frames

    def counting_frames(*args, **kwargs):
        decodes.append(args[0])
        return real_frames(*args, **kwargs)

    monkeypatch.setattr(module, "frames", counting_frames)
    monkeypatch.setattr(tracker.body_mediapipe, "frames", counting_frames)
    objects = [ObjectSpec(name="ball", prompt="tennis ball")]
    tracks = track_clip(grey_clip(tmp_path), objects, pose_model=model_path, get_tracker=lambda name: FakeMultiPromptTracker())

    assert len(decodes) == 1
    assert len(tracks.body) == FRAME_COUNT


class FakePreloadableTracker(FakeMultiPromptTracker):
    def __init__(self):
        super().__init__()
        self.loads = 0

    def load(self):
        self.loads += 1


def test_a_preloadable_tracker_is_loaded_as_its_own_stage_before_tracking(tmp_path, model_path):
    events: list[tuple[str, int, int]] = []
    tracker = FakePreloadableTracker()
    objects = [ObjectSpec(name="ball", prompt="tennis ball"), ObjectSpec(name="racket", prompt="tennis racket")]
    track_clip(
        grey_clip(tmp_path), objects, pose_model=model_path,
        get_tracker=lambda name: tracker, on_progress=lambda *event: events.append(event),
    )
    assert tracker.loads == 1  # one tracker serves both objects: loaded once
    stages = [stage for stage, _, _ in events]
    assert sorted(set(stages), key=stages.index) == ["decode", "body", "load", "objects"]
    assert [event for event in events if event[0] == "load"] == [("load", 0, 1), ("load", 1, 1)]


def test_missing_weights_found_while_preloading_fail_loudly_naming_the_tracker(tmp_path, model_path, monkeypatch):
    monkeypatch.delenv("OWLV2_CHECKPOINT", raising=False)
    with pytest.raises(TrackingError, match="'owlv2' for ball is not available"):
        track_clip(grey_clip(tmp_path), [ObjectSpec(name="ball", prompt="b")], pose_model=model_path, get_tracker=lambda name: Owlv2Tracker())


def test_progress_runs_through_decode_body_and_objects_in_order(tmp_path, model_path):
    events: list[tuple[str, int, int]] = []
    objects = [ObjectSpec(name="ball", prompt="tennis ball"), ObjectSpec(name="racket", prompt="tennis racket")]
    track_clip(
        grey_clip(tmp_path), objects, pose_model=model_path,
        get_tracker=lambda name: FakeMultiPromptTracker(), on_progress=lambda *event: events.append(event),
    )

    stages = [stage for stage, _, _ in events]
    assert sorted(set(stages), key=stages.index) == ["decode", "body", "objects"]
    assert stages == sorted(stages, key=["decode", "body", "objects"].index)  # never goes back
    for stage in ("decode", "body", "objects"):
        dones = [done for s, done, _ in events if s == stage]
        assert dones == sorted(dones) and dones[0] == 0  # each stage starts at 0 and only grows
    assert events[-1] == ("objects", FRAME_COUNT, FRAME_COUNT)  # one joint pass = one clip's worth
    assert ("body", FRAME_COUNT, FRAME_COUNT) in events


def test_progress_counts_one_pass_per_prompt_for_a_single_prompt_tracker(tmp_path, model_path):
    events: list[tuple[str, int, int]] = []
    objects = [ObjectSpec(name="ball", prompt="tennis ball"), ObjectSpec(name="racket", prompt="tennis racket")]
    track_clip(
        grey_clip(tmp_path), objects, pose_model=model_path,
        get_tracker=lambda name: FakeTracker(), on_progress=lambda *event: events.append(event),
    )
    object_events = [(done, total) for stage, done, total in events if stage == "objects"]
    assert object_events[0] == (0, 2 * FRAME_COUNT)
    assert (FRAME_COUNT, 2 * FRAME_COUNT) in object_events
    assert object_events[-1] == (2 * FRAME_COUNT, 2 * FRAME_COUNT)


def test_without_objects_body_progress_is_still_reported(tmp_path, model_path):
    events: list[tuple[str, int, int]] = []
    track_clip(grey_clip(tmp_path), [], pose_model=model_path, on_progress=lambda *event: events.append(event))
    assert {stage for stage, _, _ in events} == {"body"}
    assert events[-1][1] == FRAME_COUNT


def test_no_objects_gives_empty_objects_and_never_builds_a_tracker(tmp_path, model_path):
    def get_tracker(name):
        raise AssertionError(f"no tracker should be built, asked for {name}")

    tracks = track_clip(grey_clip(tmp_path), [], pose_model=model_path, get_tracker=get_tracker)
    assert tracks.objects == {}
    assert len(tracks.body) == FRAME_COUNT


def test_an_object_without_its_own_kind_uses_the_default_tracker(monkeypatch):
    monkeypatch.setitem(TRACKER_FOR_KIND, "ball", "tracknet")
    assert tracker_name_for("ball") == "tracknet"
    assert tracker_name_for("racket") == TRACKER_FOR_KIND["default"]


def test_an_undecodable_video_is_a_tracking_error_without_internals(tmp_path):
    bad = tmp_path / "upload.mp4"
    bad.write_bytes(b"this is not a video")
    with pytest.raises(TrackingError) as caught:
        track_clip(bad, [])
    # The message goes to the API in the callback: no paths, no library text.
    assert str(caught.value) == "the video could not be decoded"
    assert caught.value.__cause__ is not None  # the real error stays chained for the logs


def test_missing_object_weights_fail_loudly_naming_the_tracker(tmp_path, model_path, monkeypatch):
    # The real adapter, with its weights unset: it must fail before loading any library.
    monkeypatch.delenv("OWLV2_CHECKPOINT", raising=False)
    with pytest.raises(TrackingError, match="'owlv2'") as caught:
        track_clip(
            grey_clip(tmp_path),
            [ObjectSpec(name="ball", prompt="tennis ball")],
            pose_model=model_path,
            get_tracker=lambda name: Owlv2Tracker(),
        )
    assert "ball" in str(caught.value)
    assert isinstance(caught.value.__cause__, FileNotFoundError)
    assert "OWLV2_CHECKPOINT" in str(caught.value.__cause__)


def test_a_tracker_returning_the_wrong_number_of_frames_fails(tmp_path, model_path):
    class ShortTracker:
        name = "short"

        def track(self, frames, prompt):
            return [None] * (len(frames) - 1)

    with pytest.raises(ValueError, match="objects.ball"):
        track_clip(
            grey_clip(tmp_path),
            [ObjectSpec(name="ball", prompt="tennis ball")],
            pose_model=model_path,
            get_tracker=lambda name: ShortTracker(),
        )


def test_duplicate_object_names_are_refused_before_any_work(tmp_path):
    twice = [ObjectSpec(name="ball", prompt="tennis ball"), ObjectSpec(name="ball", prompt="yellow ball")]
    with pytest.raises(ValueError, match="duplicate object name 'ball'"):
        track_clip(tmp_path / "never-opened.mp4", twice)


@pytest.mark.parametrize(
    ("name", "prompt"),
    [("Ball", "tennis ball"), ("", "tennis ball"), ("ball-1", "tennis ball"), ("ball", "")],
)
def test_object_spec_rejects_bad_names_and_empty_prompts(name, prompt):
    with pytest.raises(ValidationError):
        ObjectSpec(name=name, prompt=prompt)


def test_pose_model_comes_from_env_then_the_source_checkout(monkeypatch, tmp_path):
    # A non-editable install inside the server image has no source checkout to find.
    monkeypatch.setenv(POSE_MODEL_ENV, str(tmp_path / "pose.task"))
    assert pose_model_path() == tmp_path / "pose.task"
    monkeypatch.delenv(POSE_MODEL_ENV)
    assert pose_model_path() == TRACKER_ROOT / "models" / "pose_landmarker_full.task"


class BlockFinder:
    """A tracker that 'detects' the white block from the pixels it is actually handed."""

    name = "block"

    def __init__(self) -> None:
        self.frame_shapes: list[tuple[int, ...]] = []

    def track(self, frames, prompt):
        self.frame_shapes += [frame.rgb.shape for frame in frames]
        observations = []
        for frame in frames:
            x0, y0, x1, y1 = bright_box(frame.rgb)
            observations.append(
                ObjectObservation(box=(x0, y0, x1 - x0, y1 - y0), center=((x0 + x1) / 2, (y0 + y1) / 2), confidence=1.0)
            )
        return observations


def test_a_4k_clip_is_tracked_at_the_cap_with_source_dimensions_and_true_coordinates(tmp_path, model_path):
    # iPhone library picks are often 4K: 25 MB a frame held in memory for the object trackers.
    clip = write_video(tmp_path / "4k.mp4", [block_frame(3840, 2160)] * 3, [0, 33, 67])
    finder = BlockFinder()
    tracks = track_clip(clip, [ObjectSpec(name="ball", prompt="ball")], pose_model=model_path, get_tracker=lambda name: finder)

    assert finder.frame_shapes == [(1080, 1920, 3)] * 3  # decoded at the cap, aspect kept
    assert max(finder.frame_shapes[0][:2]) <= MAX_TRACKING_LONG_EDGE
    # VideoMeta is the source's display size (the API and app draw against it), not the decode size.
    assert (tracks.video.width, tracks.video.height) == (3840, 2160)
    assert tracks.video.frame_count == len(tracks.body) == 3
    # Normalized coordinates do not depend on the decode size.
    x, y, w, h = tracks.objects["ball"][0].box
    assert (x, y, x + w, y + h) == pytest.approx(BLOCK, abs=1 / 1080)


def test_the_estimate_counts_frames_at_the_capped_size():
    assert estimated_decoded_bytes(3840, 2160, 600) == 1920 * 1080 * 3 * 600
    assert estimated_decoded_bytes(1280, 720, 600) == 1280 * 720 * 3 * 600


def test_the_frame_budget_fits_the_app_and_refuses_what_would_not_fit():
    assert DECODED_FRAMES_BUDGET_BYTES < CONTAINER_MEMORY_BYTES
    # Fits: the app's own capture (720p30, 20 s), and 20 s of 4K60 (decoded at 1920).
    assert estimated_decoded_bytes(1280, 720, 20 * 30) <= DECODED_FRAMES_BUDGET_BYTES
    assert estimated_decoded_bytes(3840, 2160, 20 * 60) <= DECODED_FRAMES_BUDGET_BYTES
    # Refused: 20 s of 1080p slow motion at 240 fps (30 GB decoded).
    assert estimated_decoded_bytes(1920, 1080, 20 * 240) > DECODED_FRAMES_BUDGET_BYTES


def test_a_clip_over_the_frame_budget_is_refused_before_any_tracking(tmp_path, monkeypatch):
    monkeypatch.setattr("tracker.track_clip.DECODED_FRAMES_BUDGET_BYTES", 320 * 240 * 3 * FRAME_COUNT - 1)

    def get_tracker(name):
        raise AssertionError("no tracker may run on a refused clip")

    with pytest.raises(TrackingError) as caught:
        # A missing pose model proves body tracking never started either.
        track_clip(
            grey_clip(tmp_path),
            [ObjectSpec(name="ball", prompt="tennis ball")],
            pose_model=tmp_path / "absent.task",
            get_tracker=get_tracker,
        )
    assert str(caught.value) == "the video is too long to track"


def test_the_frame_budget_does_not_apply_without_objects(tmp_path, model_path, monkeypatch):
    # Body tracking streams frame by frame; only object trackers hold the clip.
    monkeypatch.setattr("tracker.track_clip.DECODED_FRAMES_BUDGET_BYTES", 1)
    assert len(track_clip(grey_clip(tmp_path), [], pose_model=model_path).body) == FRAME_COUNT

from pathlib import Path

import numpy as np
import pytest
from pydantic import ValidationError

from tracker import TRACKER_VERSION
from tracker.contract import ClipTracks, ObjectObservation
from tracker.objects import TRACKER_FOR_KIND
from tracker.objects.owlv2 import Owlv2Tracker
from tracker.track_clip import (
    POSE_MODEL_ENV,
    ObjectSpec,
    TrackingError,
    pose_model_path,
    track_clip,
    tracker_name_for,
)

from conftest import TRACKER_ROOT, write_video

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
    # Both kinds resolve through TRACKER_FOR_KIND (provisional: OWLv2 for everything).
    assert asked_for == [tracker_name_for("ball"), tracker_name_for("racket")] == ["owlv2", "owlv2"]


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

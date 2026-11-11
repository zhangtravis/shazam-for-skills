import gzip
import json

import numpy as np
import pytest

from tracker.cli import main, parse_object_specs
from tracker.contract import ObjectObservation
from tracker.objects import get_object_tracker
from tracker.track_clip import POSE_MODEL_ENV, ObjectSpec

from conftest import write_video

SEEN = ObjectObservation(box=(0.1, 0.2, 0.3, 0.4), center=(0.25, 0.4), confidence=0.9)


def grey_clip(tmp_path):
    grey = np.full((240, 320, 3), 128, dtype=np.uint8)
    return write_video(tmp_path / "v.mkv", [grey] * 4, [0, 33, 67, 100])


def test_track_writes_valid_gzipped_cliptracks(tmp_path, model_path):
    video = grey_clip(tmp_path)
    out = tmp_path / "tracks.json.gz"
    assert main(["track", str(video), "--out", str(out), "--model", str(model_path)]) == 0
    data = json.loads(gzip.decompress(out.read_bytes()))
    assert data["formatVersion"] == 1
    assert data["video"]["frameCount"] == 4 == len(data["body"])
    assert data["objects"] == {}


def test_missing_video_returns_error_code(tmp_path, capsys):
    assert main(["track", str(tmp_path / "nope.mp4"), "--out", str(tmp_path / "o.gz")]) == 1
    assert "error:" in capsys.readouterr().err


def test_parse_object_specs():
    assert parse_object_specs(["ball=tennis ball", "racket=tennis racket"]) == [
        ObjectSpec(name="ball", prompt="tennis ball"),
        ObjectSpec(name="racket", prompt="tennis racket"),
    ]


@pytest.mark.parametrize("specs", [["ball"], ["=tennis ball"], ["ball="], ["Ball=tennis ball"]])
def test_parse_object_specs_rejects_malformed(specs):
    with pytest.raises(ValueError):
        parse_object_specs(specs)


def test_parse_object_specs_rejects_a_repeated_name():
    # A dict would keep the last one silently.
    with pytest.raises(ValueError, match="duplicate object name 'ball'"):
        parse_object_specs(["ball=tennis ball", "ball=yellow ball"])


def test_track_with_objects_writes_one_entry_per_frame_per_object(tmp_path, model_path, monkeypatch):
    class FakeTracker:
        name = "fake"

        def track(self, frames, prompt):
            return [SEEN] * len(frames)

    monkeypatch.setattr("tracker.track_clip.get_object_tracker", lambda name: FakeTracker())
    out = tmp_path / "tracks.json.gz"
    argv = ["track", str(grey_clip(tmp_path)), "--out", str(out), "--model", str(model_path)]
    assert main([*argv, "--object", "ball=tennis ball", "--object", "racket=tennis racket"]) == 0
    data = json.loads(gzip.decompress(out.read_bytes()))
    assert sorted(data["objects"]) == ["ball", "racket"]
    assert all(len(track) == data["video"]["frameCount"] == 4 for track in data["objects"].values())
    assert data["objects"]["ball"][0]["confidence"] == 0.9


def test_an_object_whose_weights_are_missing_exits_1_naming_the_variable(tmp_path, model_path, monkeypatch, capsys):
    monkeypatch.delenv("OWLV2_CHECKPOINT", raising=False)
    get_object_tracker.cache_clear()  # a fresh adapter, so its weights have never loaded
    out = tmp_path / "tracks.json.gz"
    argv = ["track", str(grey_clip(tmp_path)), "--out", str(out), "--model", str(model_path), "--object", "ball=tennis ball"]
    assert main(argv) == 1
    err = capsys.readouterr().err
    assert "'owlv2'" in err and "OWLV2_CHECKPOINT" in err  # the reason, then its cause for the operator
    assert not out.exists()


def test_the_pose_model_defaults_to_the_env_variable(tmp_path, model_path, monkeypatch):
    monkeypatch.setenv(POSE_MODEL_ENV, str(model_path))
    out = tmp_path / "tracks.json.gz"
    assert main(["track", str(grey_clip(tmp_path)), "--out", str(out)]) == 0
    monkeypatch.setenv(POSE_MODEL_ENV, str(tmp_path / "absent.task"))
    assert main(["track", str(grey_clip(tmp_path)), "--out", str(out)]) == 1

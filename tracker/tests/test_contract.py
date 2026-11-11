import json
from pathlib import Path

import pytest
from pydantic import ValidationError

from tracker.contract import ClipTracks

FIXTURE = Path(__file__).resolve().parents[2] / "pipeline" / "test" / "fixtures" / "tracks-contract-v1.json"


def _fixture() -> dict:
    return json.loads(FIXTURE.read_text())


def test_contract_round_trips_the_shared_fixture():
    raw = _fixture()
    tracks = ClipTracks.model_validate(raw)
    dumped = json.loads(tracks.model_dump_json(by_alias=True, exclude_none=False))
    assert dumped == raw


def test_undetected_frame_dumps_without_image_or_world_keys():
    dumped = json.loads(ClipTracks.model_validate(_fixture()).model_dump_json(by_alias=True))
    assert dumped["body"][1] == {"frameIdx": 1, "timestampMs": 33, "detected": False}


def test_rejects_body_length_not_matching_frame_count():
    raw = _fixture()
    raw["body"] = raw["body"][:-1]
    with pytest.raises(ValidationError):
        ClipTracks.model_validate(raw)


def test_rejects_non_contiguous_frame_idx():
    raw = _fixture()
    raw["body"][2]["frameIdx"] = 5
    with pytest.raises(ValidationError):
        ClipTracks.model_validate(raw)


def test_rejects_detected_frame_with_wrong_landmark_count():
    raw = _fixture()
    raw["body"][0]["image"] = raw["body"][0]["image"][:-1]
    with pytest.raises(ValidationError):
        ClipTracks.model_validate(raw)


def test_rejects_undetected_frame_carrying_landmarks():
    raw = _fixture()
    raw["body"][1]["image"] = raw["body"][0]["image"]
    with pytest.raises(ValidationError):
        ClipTracks.model_validate(raw)


def test_rejects_box_extending_outside_image():
    raw = _fixture()
    obs = {"box": [0.8, 0.1, 0.4, 0.1], "center": [0.9, 0.15], "confidence": 0.5}
    raw["objects"] = {"ball": [obs, None, None]}
    with pytest.raises(ValidationError):
        ClipTracks.model_validate(raw)


def test_rejects_object_track_of_wrong_length():
    raw = _fixture()
    raw["objects"] = {"ball": [None]}
    with pytest.raises(ValidationError):
        ClipTracks.model_validate(raw)

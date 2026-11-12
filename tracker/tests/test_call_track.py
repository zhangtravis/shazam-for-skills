"""call_track.py: the script-side caller of the deployed `track` function. No Modal account needed."""

import importlib.util
from types import ModuleType

import modal
import pytest

from conftest import TRACKER_ROOT

VIDEO_URL = "https://storage.example/object/sign/video-clips/a.mp4?token=download-secret"
UPLOAD_URL = "https://storage.example/object/upload/sign/tracks/a.tracks.json.gz?token=upload-secret"


def load(name: str) -> ModuleType:
    spec = importlib.util.spec_from_file_location(name, TRACKER_ROOT / f"{name}.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


@pytest.fixture(scope="module")
def call_track() -> ModuleType:
    return load("call_track")


def wire(**overrides) -> dict:
    body = {
        "clipId": "live-check-a",
        "videoUrl": VIDEO_URL,
        "tracksUploadUrl": UPLOAD_URL,
        "objects": [{"name": "ball", "prompt": "tennis ball"}],
        "callbackUrl": None,
    }
    return {**body, **overrides}


class Remote:
    def __init__(self):
        self.payloads: list[dict] = []

    def __call__(self, payload: dict) -> dict:
        self.payloads.append(payload)
        return {"clipId": payload["clipId"], "status": "ok", "trackerVersion": "1.0.0", "gpuSeconds": 41.2}


class Clock:
    def __init__(self, *readings: float):
        self.readings = list(readings)

    def __call__(self) -> float:
        return self.readings.pop(0)


def test_it_targets_the_deployed_apps_track_function(call_track):
    modal_app = load("modal_app")
    assert call_track.APP_NAME == modal_app.APP_NAME
    # Modal names a function after its `def`, which is the module attribute here.
    assert isinstance(getattr(modal_app, call_track.FUNCTION_NAME), modal.Function)


def test_it_sends_the_validated_request_and_returns_the_report_and_wall_time(call_track):
    remote = Remote()
    result = call_track.call_track(wire(), remote, clock=Clock(10.0, 52.04))
    assert remote.payloads == [wire()]
    assert result == {
        "report": {"clipId": "live-check-a", "status": "ok", "trackerVersion": "1.0.0", "gpuSeconds": 41.2},
        "wallSeconds": 42.0,
    }


def test_a_callback_url_is_refused_before_any_gpu_is_billed(call_track):
    remote = Remote()
    with pytest.raises(call_track.BadRequest, match="callbackUrl must be null"):
        call_track.call_track(wire(callbackUrl="https://api.example/v1/internal/tracker-callback"), remote)
    assert remote.payloads == []


def test_an_invalid_request_is_refused_without_echoing_the_signed_urls(call_track):
    remote = Remote()
    with pytest.raises(call_track.BadRequest) as raised:
        call_track.call_track(wire(objects=[{"name": "Bad Name", "prompt": "x"}]), remote)
    assert "objects" in str(raised.value)
    assert "secret" not in str(raised.value)
    assert remote.payloads == []

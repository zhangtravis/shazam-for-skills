"""call_track.py: the script-side caller of the deployed `track` function. No Modal account needed."""

import importlib.util
import json
import sys
from types import ModuleType

import modal
import pytest

from conftest import TRACKER_ROOT
from tracker.service import JobFailed

VIDEO_URL = "https://storage.example/object/sign/video-clips/a.mp4?token=download-secret"
UPLOAD_URL = "https://storage.example/object/upload/sign/tracks/a.tracks.json.gz?token=upload-secret"


sys.path.insert(0, str(TRACKER_ROOT))  # call_track imports modal_app, as it can when run as a script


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


class FakeCall:
    def __init__(self, outcome):
        self.outcome = outcome
        self.get_timeouts: list[float] = []
        self.cancels: list[dict] = []

    def get(self, timeout=None):
        self.get_timeouts.append(timeout)
        if isinstance(self.outcome, BaseException):
            raise self.outcome
        return self.outcome

    def cancel(self, **kwargs):
        self.cancels.append(kwargs)


class FakeFunction:
    def __init__(self, call):
        self.call = call
        self.payloads: list[dict] = []

    def spawn(self, payload):
        self.payloads.append(payload)
        return self.call


REPORT = {"clipId": "live-check-a", "status": "ok", "trackerVersion": "1.0.0", "gpuSeconds": 41.2}


def run_with(call_track, call, raw=None, timeout=5):
    function = FakeFunction(call)
    code = call_track.run(wire() if raw is None else raw, lookup=lambda app, name: function, timeout=timeout)
    return code, function


def test_the_wait_bound_is_derived_from_the_server_timeout(call_track):
    server = load("modal_app").TRACK_TIMEOUT_SECONDS
    assert call_track.WAIT_TIMEOUT_SECONDS == server + call_track.WAIT_GRACE_SECONDS


def test_a_successful_call_prints_only_the_report_and_is_not_cancelled(call_track, capsys):
    call = FakeCall(REPORT)
    code, function = run_with(call_track, call)
    out, err = capsys.readouterr()
    assert code == 0
    assert json.loads(out)["report"] == REPORT
    assert err == ""
    assert function.payloads == [wire()]
    assert call.get_timeouts == [5]
    assert call.cancels == []


def test_a_timeout_cancels_the_call_and_fails_on_one_line(call_track, capsys):
    call = FakeCall(TimeoutError())
    code, _ = run_with(call_track, call)
    out, err = capsys.readouterr()
    assert code != 0
    assert out == ""
    assert call.cancels == [{"terminate_containers": True}]
    assert len(err.strip().splitlines()) == 1


def test_a_modal_function_timeout_also_cancels(call_track):
    call = FakeCall(modal.exception.FunctionTimeoutError("too slow"))
    code, _ = run_with(call_track, call)
    assert code != 0
    assert len(call.cancels) == 1


def test_an_exception_from_get_cancels_without_leaking_its_message(call_track, capsys):
    call = FakeCall(RuntimeError(f"boom {UPLOAD_URL}"))
    code, _ = run_with(call_track, call)
    out, err = capsys.readouterr()
    assert code != 0
    assert out == ""
    assert len(call.cancels) == 1
    assert "secret" not in err
    assert len(err.strip().splitlines()) == 1


def test_a_remote_job_failure_prints_its_safe_reason_on_one_line(call_track, capsys):
    call = FakeCall(JobFailed("could not download the video"))
    code, _ = run_with(call_track, call)
    _, err = capsys.readouterr()
    assert code != 0
    assert err.strip() == "error: tracking call failed (JobFailed: could not download the video)"
    assert len(call.cancels) == 1


def test_a_url_in_a_job_failure_reason_is_never_printed(call_track, capsys):
    call = FakeCall(JobFailed(f"bad\nthing at {UPLOAD_URL}?token=secret"))
    code, _ = run_with(call_track, call)
    _, err = capsys.readouterr()
    assert code != 0
    assert "secret" not in err
    assert "https://" not in err
    assert len(err.strip().splitlines()) == 1


def test_sigterm_cancels(call_track, capsys):
    call = FakeCall(call_track.Terminated("terminated by SIGTERM"))
    code, _ = run_with(call_track, call)
    assert code != 0
    assert len(call.cancels) == 1
    assert len(capsys.readouterr().err.strip().splitlines()) == 1


def test_the_sigterm_handler_raises_terminated(call_track):
    with pytest.raises(call_track.Terminated):
        call_track._raise_terminated(15, None)


def test_ctrl_c_cancels(call_track):
    call = FakeCall(KeyboardInterrupt())
    code, _ = run_with(call_track, call)
    assert code != 0
    assert len(call.cancels) == 1


def test_a_failed_cancel_does_not_mask_the_original_failure(call_track, capsys):
    call = FakeCall(TimeoutError())

    def broken_cancel(**kwargs):
        raise RuntimeError("cancel failed")

    call.cancel = broken_cancel
    code, _ = run_with(call_track, call)
    assert code != 0
    assert "no result within" in capsys.readouterr().err


def test_a_bad_request_never_spawns(call_track, capsys):
    call = FakeCall(REPORT)
    code, function = run_with(call_track, call, raw=wire(callbackUrl="https://api.example/cb"))
    assert code != 0
    assert function.payloads == []
    assert "callbackUrl must be null" in capsys.readouterr().err


def test_sigterm_during_spawn_exits_on_one_line_without_a_cancel_attempt(call_track, capsys):
    # spawn() raising means no handle was returned, so there is nothing to cancel.
    class SpawnInterrupted:
        def __init__(self):
            self.spawned = FakeCall(REPORT)

        def spawn(self, payload):
            raise call_track.Terminated("terminated by SIGTERM")

    function = SpawnInterrupted()
    code = call_track.run(wire(), lookup=lambda app, name: function, timeout=5)
    assert code != 0
    assert function.spawned.cancels == []
    assert len(capsys.readouterr().err.strip().splitlines()) == 1


def test_sigterm_right_after_spawn_returns_is_cancelled(call_track):
    call = FakeCall(call_track.Terminated("terminated by SIGTERM"))
    code, function = run_with(call_track, call)
    assert code != 0
    assert call.cancels == [{"terminate_containers": True}]


def test_sigterm_while_reading_stdin_is_one_line(call_track, capsys):
    class Stream:
        def read(self, *args):
            raise call_track.Terminated("terminated by SIGTERM")

    assert call_track.run_stdin(Stream()) != 0
    assert len(capsys.readouterr().err.strip().splitlines()) == 1


def test_invalid_json_on_stdin_is_one_line(call_track, capsys):
    import io

    assert call_track.run_stdin(io.StringIO("{nope")) != 0
    assert len(capsys.readouterr().err.strip().splitlines()) == 1

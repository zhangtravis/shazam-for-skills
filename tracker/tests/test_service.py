import asyncio
import gzip
import json
import logging
import threading
from collections.abc import Iterator
from email.message import Message
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import numpy as np
import pytest

from tracker import TRACKER_VERSION
from tracker.contract import ClipTracks
from tracker.service import (
    CALLBACK_ATTEMPTS,
    CALLBACK_SECRET_HEADER,
    MAX_VIDEO_BYTES,
    CallbackFailed,
    DownloadTooLarge,
    HttpError,
    JobFailed,
    ObjectSpec,
    TrackRequest,
    UrllibHttpClient,
    dump_track_request,
    handle_submit,
    parse_track_request,
    run_job,
)
from tracker.track_clip import TrackingError

from conftest import write_video

VIDEO_URL = "https://storage.example/object/sign/videos/clip-1.mp4?token=download"
UPLOAD_URL = "https://storage.example/object/upload/sign/tracks/clip-1.tracks.json.gz?token=upload"
CALLBACK_URL = "https://api.example/v1/internal/tracker-callback"
CALLBACK_SECRET = "callback-secret"
SUBMIT_TOKEN = "submit-token"
VIDEO_BYTES = b"pretend this is an mp4"


def request(callback_url: str | None = CALLBACK_URL) -> TrackRequest:
    return TrackRequest(
        clip_id="clip-1",
        video_url=VIDEO_URL,
        tracks_upload_url=UPLOAD_URL,
        objects=[ObjectSpec(name="ball", prompt="tennis ball")],
        callback_url=callback_url,
    )


def one_frame_tracks() -> ClipTracks:
    return ClipTracks.model_validate(
        {
            "trackerVersion": TRACKER_VERSION,
            "video": {"width": 320, "height": 240, "fps": 30, "frameCount": 1, "durationMs": 33.3},
            "body": [{"frameIdx": 0, "timestampMs": 0, "detected": False}],
            "objects": {"ball": [None]},
        }
    )


class FakeHttp:
    """Records every request in order; can be told to fail some of them."""

    def __init__(self, video: bytes = VIDEO_BYTES, fail_get: bool = False, fail_put: bool = False, callback_failures: int = 0):
        self.video = video
        self.fail_get = fail_get
        self.fail_put = fail_put
        self.callback_failures = callback_failures
        self.calls: list[tuple[str, str]] = []
        self.put_body: bytes | None = None
        self.put_headers: dict[str, str] = {}
        self.callbacks: list[tuple[dict, dict[str, str]]] = []

    def download(self, url: str, dest: Path, max_bytes: int) -> None:
        self.calls.append(("GET", url))
        if self.fail_get:
            raise HttpError("GET", 403, "signature expired")
        if len(self.video) > max_bytes:
            raise DownloadTooLarge(f"{len(self.video)} bytes > {max_bytes}")
        dest.write_bytes(self.video)

    def put(self, url: str, body: bytes, headers) -> None:
        self.calls.append(("PUT", url))
        self.put_body, self.put_headers = body, dict(headers)
        if self.fail_put:
            raise HttpError("PUT", 400, "bucket not found")

    def post_json(self, url: str, body, headers) -> None:
        self.calls.append(("POST", url))
        self.callbacks.append((dict(body), dict(headers)))
        if self.callback_failures > 0:
            self.callback_failures -= 1
            raise HttpError("POST", 503, "unavailable")


class FakeTrack:
    """Stands in for track_clip; remembers the downloaded file it was handed."""

    def __init__(self, result: ClipTracks | Exception | None = None):
        self.result = result if result is not None else one_frame_tracks()
        self.seen_video: Path | None = None
        self.seen_bytes: bytes | None = None
        self.seen_objects = None

    def __call__(self, video: Path, objects, *, on_progress):
        self.seen_video, self.seen_bytes, self.seen_objects = video, video.read_bytes(), objects
        if isinstance(self.result, Exception):
            raise self.result
        return self.result


class Clock:
    def __init__(self, *readings: float):
        self.readings = list(readings)

    def __call__(self) -> float:
        return self.readings.pop(0)


# The clock is read when the download starts, when the upload starts and when the job
# ends (FakeTrack reports no stages of its own, so download time includes tracking).
JOB_CLOCK = (100.0, 110.0, 112.34)
JOB_GPU_SECONDS = 12.3
JOB_STAGE_SECONDS = {"download": 10.0, "upload": 2.3}


def run(req: TrackRequest, http: FakeHttp, track=None, clock=None, sleeps: list[float] | None = None, start_reporter=None) -> dict:
    return run_job(
        req,
        http,
        callback_secret=CALLBACK_SECRET,
        track=track or FakeTrack(),
        clock=clock or Clock(*JOB_CLOCK),
        sleep=(sleeps.append if sleeps is not None else lambda seconds: None),
        start_reporter=start_reporter,
    )


# --- run_job --------------------------------------------------------------------------------


def test_run_job_puts_tracks_then_calls_back_ok():
    http, track = FakeHttp(), FakeTrack()
    run(request(), http, track=track)

    assert http.calls == [("GET", VIDEO_URL), ("PUT", UPLOAD_URL), ("POST", CALLBACK_URL)]
    assert track.seen_bytes == VIDEO_BYTES
    assert track.seen_objects == [ObjectSpec(name="ball", prompt="tennis ball")]
    # The tracks object is a gzip file, labelled as one and NOT as gzip-encoded JSON:
    # Storage would then serve it back with Content-Encoding and clients would inflate it
    # behind the reader's back. The reader gunzips explicitly (R15).
    assert http.put_headers == {"Content-Type": "application/gzip"}
    assert http.put_body[:2] == b"\x1f\x8b"
    stored = ClipTracks.model_validate_json(gzip.decompress(http.put_body))
    assert stored == one_frame_tracks()
    body, headers = http.callbacks[0]
    assert body == {
        "clipId": "clip-1", "status": "ok", "trackerVersion": TRACKER_VERSION,
        "gpuSeconds": JOB_GPU_SECONDS, "stageSeconds": JOB_STAGE_SECONDS,
    }
    assert headers == {CALLBACK_SECRET_HEADER: CALLBACK_SECRET}


def test_run_job_reports_error_and_puts_nothing_when_decoding_fails():
    # The real track_clip on bytes that are not a video.
    http = FakeHttp(video=b"not a video at all")
    run_job(request(), http, callback_secret=CALLBACK_SECRET, sleep=lambda seconds: None, start_reporter=None)

    assert http.calls == [("GET", VIDEO_URL), ("POST", CALLBACK_URL)]
    body, _ = http.callbacks[0]
    assert body["status"] == "error"
    assert body["error"] == "the video could not be decoded"
    assert body["clipId"] == "clip-1" and body["trackerVersion"] == TRACKER_VERSION
    assert isinstance(body["gpuSeconds"], float)


def test_a_failed_put_reports_error_and_never_ok():
    http = FakeHttp(fail_put=True)
    run(request(), http)

    assert http.calls == [("GET", VIDEO_URL), ("PUT", UPLOAD_URL), ("POST", CALLBACK_URL)]
    assert [body["status"] for body, _ in http.callbacks] == ["error"]
    assert http.callbacks[0][0]["error"] == "could not upload the tracks"


def test_a_failed_download_reports_error_without_tracking():
    http, track = FakeHttp(fail_get=True), FakeTrack()
    run(request(), http, track=track)

    assert http.calls == [("GET", VIDEO_URL), ("POST", CALLBACK_URL)]
    assert track.seen_video is None
    assert http.callbacks[0][0]["error"] == "could not download the video"


def test_an_oversized_download_is_refused_with_an_error_callback(monkeypatch):
    monkeypatch.setattr("tracker.service.MAX_VIDEO_BYTES", len(VIDEO_BYTES) - 1)
    http, track = FakeHttp(), FakeTrack()
    run(request(), http, track=track)

    assert http.calls == [("GET", VIDEO_URL), ("POST", CALLBACK_URL)]
    assert track.seen_video is None
    assert http.callbacks[0][0]["error"] == "the video file is too large"


def test_the_download_cap_allows_a_long_4k_phone_clip():
    # 20 s (the app's cap) of 4K60 H.264 at ~100 Mbit/s is ~250 MB.
    assert MAX_VIDEO_BYTES >= 250 * 10**6


def test_a_clip_too_big_to_hold_in_memory_gets_an_error_callback_not_an_oom(tmp_path, monkeypatch):
    # Real track_clip on a real clip, with the frame budget shrunk below its size: the
    # job must refuse it up front and report it, not be killed mid-decode.
    grey = np.full((240, 320, 3), 128, dtype=np.uint8)
    clip = write_video(tmp_path / "clip.mkv", [grey] * 3, [0, 33, 67]).read_bytes()
    monkeypatch.setattr("tracker.track_clip.DECODED_FRAMES_BUDGET_BYTES", 320 * 240 * 3 * 3 - 1)
    http = FakeHttp(video=clip)
    run_job(request(), http, callback_secret=CALLBACK_SECRET, sleep=lambda seconds: None, start_reporter=None)

    assert http.calls == [("GET", VIDEO_URL), ("POST", CALLBACK_URL)]
    assert http.callbacks[0][0]["status"] == "error"
    assert http.callbacks[0][0]["error"] == "the video is too long to track"


def test_a_tracking_error_reason_reaches_the_callback():
    reason = "object tracker 'sam3' for 'ball' is not available on this server"
    http = FakeHttp()
    run(request(), http, track=FakeTrack(TrackingError(reason)))
    assert http.callbacks[0][0]["error"] == reason


def test_an_unexpected_failure_sends_a_generic_reason_and_logs_the_traceback(caplog):
    http = FakeHttp()
    with caplog.at_level(logging.ERROR, logger="tracker.service"):
        run(request(), http, track=FakeTrack(RuntimeError("CUDA error at /opt/secret/path.py:12")))

    body, _ = http.callbacks[0]
    assert body["error"] == "tracking failed"
    assert "CUDA" not in json.dumps(body)  # internals stay on the server
    logged = caplog.records[-1]
    assert "clip-1" in logged.getMessage()
    assert logged.exc_info is not None and "CUDA error" in str(logged.exc_info[1])


def test_logs_never_carry_the_signed_urls(caplog):
    http = FakeHttp(fail_put=True)
    with caplog.at_level(logging.DEBUG, logger="tracker"):
        run(request(), http)
    assert "token=" not in caplog.text


def test_the_downloaded_video_is_deleted_after_the_job():
    track = FakeTrack()
    run(request(), FakeHttp(), track=track)
    assert track.seen_video is not None and not track.seen_video.exists()


def test_the_callback_is_retried_with_backoff():
    http, sleeps = FakeHttp(callback_failures=2), []
    run(request(), http, sleeps=sleeps)

    assert [call for call in http.calls if call[0] == "POST"] == [("POST", CALLBACK_URL)] * CALLBACK_ATTEMPTS
    assert sleeps == [2.0, 4.0]
    assert all(body["status"] == "ok" for body, _ in http.callbacks)


def test_the_callback_gives_up_after_three_attempts_and_raises():
    http, sleeps = FakeHttp(callback_failures=CALLBACK_ATTEMPTS), []
    with pytest.raises(CallbackFailed):
        run(request(), http, sleeps=sleeps)
    assert len(http.callbacks) == CALLBACK_ATTEMPTS
    assert len(sleeps) == CALLBACK_ATTEMPTS - 1


def test_callback_is_skipped_when_no_url():
    http = FakeHttp()
    run(request(callback_url=None), http)
    assert http.calls == [("GET", VIDEO_URL), ("PUT", UPLOAD_URL)]


def test_with_no_callback_the_caller_still_gets_the_report():
    # A script calls the Modal function directly and has no callback to read
    # gpuSeconds from (scripts/trackReferences.ts), so the job returns the report.
    report = run(request(callback_url=None), FakeHttp())
    assert report == {
        "clipId": "clip-1", "status": "ok", "trackerVersion": TRACKER_VERSION,
        "gpuSeconds": JOB_GPU_SECONDS, "stageSeconds": JOB_STAGE_SECONDS,
    }


def test_the_returned_report_is_the_body_the_callback_carried():
    http = FakeHttp(fail_put=True)
    report = run(request(), http)
    assert report == http.callbacks[0][0]
    assert report["status"] == "error"


def test_a_failure_with_no_callback_url_raises_so_it_is_not_silent():
    http = FakeHttp(fail_put=True)
    with pytest.raises(JobFailed, match="could not upload the tracks"):
        run(request(callback_url=None), http)
    assert http.calls == [("GET", VIDEO_URL), ("PUT", UPLOAD_URL)]


def test_a_callback_url_without_a_secret_fails_before_any_work():
    http = FakeHttp()
    with pytest.raises(RuntimeError, match="TRACKER_CALLBACK_SECRET"):
        run_job(request(), http, callback_secret="", track=FakeTrack())
    assert http.calls == []


def test_a_real_job_reports_how_long_each_stage_took(tmp_path, model_path, monkeypatch):
    """The real track_clip, so decode/body/objects come from its own stage events."""
    import tracker.track_clip as module

    from conftest import write_video as encode

    grey = np.full((240, 320, 3), 128, dtype=np.uint8)
    clip_bytes = encode(tmp_path / "clip.mkv", [grey] * 3, [0, 33, 66]).read_bytes()
    monkeypatch.setattr(module, "pose_model_path", lambda: model_path)

    class NoneTracker:
        name = "none"

        def track(self, frames, prompt):
            return [None] * len(frames)

    def track(video, objects, *, on_progress):
        return module.track_clip(video, objects, get_tracker=lambda name: NoneTracker(), on_progress=on_progress)

    body = run_job(request(), FakeHttp(video=clip_bytes), callback_secret=CALLBACK_SECRET, track=track, start_reporter=None)
    assert body["status"] == "ok"
    assert list(body["stageSeconds"]) == ["download", "decode", "body", "objects", "upload"]
    assert all(seconds >= 0 for seconds in body["stageSeconds"].values())
    assert sum(body["stageSeconds"].values()) == pytest.approx(body["gpuSeconds"], abs=0.3)


class SyncReporter:
    """A ProgressReporter without its thread: sends every update at once, records close()."""

    def __init__(self, send):
        self.send = send
        self.closed = False

    def __call__(self, stage: str, done: int, total: int) -> None:
        from tracker.progress import overall_fraction

        if not self.closed:
            self.send(stage, overall_fraction(stage, done, total))

    def close(self) -> None:
        self.closed = True


def test_progress_goes_to_the_callback_url_with_the_secret_before_the_final_callback():
    http = FakeHttp()
    reporters: list[SyncReporter] = []

    def start(send):
        reporters.append(SyncReporter(send))
        return reporters[0]

    run(request(), http, start_reporter=start)

    progress = [(body, headers) for body, headers in http.callbacks if body["status"] == "progress"]
    final = [body for body, _ in http.callbacks if body["status"] != "progress"]
    assert [body["stage"] for body, _ in progress] == ["download", "download", "upload", "upload"]
    assert all(body["clipId"] == "clip-1" and 0.0 <= body["fraction"] <= 1.0 for body, _ in progress)
    assert all(headers == {CALLBACK_SECRET_HEADER: CALLBACK_SECRET} for _, headers in progress)
    assert [body["status"] for body in final] == ["ok"]
    assert http.callbacks[-1][0]["status"] == "ok"  # the terminal callback is always last
    assert reporters[0].closed


def test_no_progress_is_sent_without_a_callback_url():
    started = []
    run_job(
        request(callback_url=None), FakeHttp(), callback_secret="", track=FakeTrack(),
        clock=Clock(*JOB_CLOCK), start_reporter=lambda send: started.append(send),
    )
    assert started == []


def test_the_reporter_is_closed_even_when_the_job_fails():
    reporters: list[SyncReporter] = []

    def start(send):
        reporters.append(SyncReporter(send))
        return reporters[0]

    run(request(), FakeHttp(fail_get=True), start_reporter=start)
    assert reporters[0].closed


# --- the submit endpoint ----------------------------------------------------------------------


def wire_body(**overrides) -> dict:
    body = {
        "clipId": "clip-1",
        "videoUrl": VIDEO_URL,
        "tracksUploadUrl": UPLOAD_URL,
        "objects": [{"name": "ball", "prompt": "tennis ball"}, {"name": "racket", "prompt": "tennis racket"}],
        "callbackUrl": CALLBACK_URL,
    }
    body.update(overrides)
    return body


class FakeSpawn:
    def __init__(self) -> None:
        self.payloads: list[dict] = []

    async def __call__(self, payload: dict) -> str:
        self.payloads.append(payload)
        return "fc-123"


def submit(authorization: str | None, body: bytes, spawn: FakeSpawn, token: str = SUBMIT_TOKEN):
    return asyncio.run(handle_submit(authorization, body, expected_token=token, spawn=spawn))


@pytest.mark.parametrize(
    "authorization",
    [None, "", "Bearer", "Bearer ", "Bearer wrong-token", f"Basic {SUBMIT_TOKEN}", SUBMIT_TOKEN, f"Bearer {SUBMIT_TOKEN}x"],
)
def test_submit_rejects_a_missing_or_wrong_token(authorization):
    spawn = FakeSpawn()
    response = submit(authorization, json.dumps(wire_body()).encode(), spawn)
    assert response.status == 401
    assert response.body == {"error": "unauthorized"}
    assert spawn.payloads == []


def test_submit_checks_the_token_before_reading_the_body():
    response = submit("Bearer wrong-token", b"{not json", FakeSpawn())
    assert response.status == 401


def test_submit_spawns_the_job_and_returns_202_with_the_call_id():
    spawn = FakeSpawn()
    response = submit(f"Bearer {SUBMIT_TOKEN}", json.dumps(wire_body()).encode(), spawn)
    assert (response.status, response.body) == (202, {"callId": "fc-123"})
    assert spawn.payloads == [wire_body()]
    assert parse_track_request(spawn.payloads[0]).objects[1] == ObjectSpec(name="racket", prompt="tennis racket")


def test_submit_accepts_a_lowercase_scheme_and_a_null_callback():
    spawn = FakeSpawn()
    response = submit(f"bearer {SUBMIT_TOKEN}", json.dumps(wire_body(callbackUrl=None)).encode(), spawn)
    assert response.status == 202
    assert parse_track_request(spawn.payloads[0]).callback_url is None


@pytest.mark.parametrize(
    ("body", "complaint"),
    [
        (b"{not json", "body is not JSON"),
        (json.dumps({k: v for k, v in wire_body().items() if k != "callbackUrl"}).encode(), "callbackUrl"),
        (json.dumps(wire_body(videoUrl="ftp://example/clip.mp4")).encode(), "videoUrl"),
        (json.dumps(wire_body(objects=[{"name": "Ball", "prompt": "tennis ball"}])).encode(), "objects.0.name"),
        (json.dumps(wire_body(objects=[{"name": "ball", "prompt": "a"}, {"name": "ball", "prompt": "b"}])).encode(), "duplicate object name 'ball'"),
        (json.dumps(wire_body(clipId="")).encode(), "clipId"),
        (json.dumps(wire_body(unexpected=1)).encode(), "unexpected"),
        (json.dumps([1, 2]).encode(), "body"),
    ],
)
def test_submit_rejects_an_invalid_body_with_400(body, complaint):
    spawn = FakeSpawn()
    response = submit(f"Bearer {SUBMIT_TOKEN}", body, spawn)
    assert response.status == 400
    assert complaint in response.body["error"]
    assert "token=" not in response.body["error"]  # never echo the signed URLs back
    assert spawn.payloads == []


def test_submit_refuses_to_run_without_a_configured_token():
    with pytest.raises(RuntimeError, match="TRACKER_SUBMIT_TOKEN"):
        submit("Bearer ", json.dumps(wire_body()).encode(), FakeSpawn(), token="")


def test_track_request_round_trips_through_camelcase_json():
    assert parse_track_request(dump_track_request(request())) == request()
    assert dump_track_request(request())["tracksUploadUrl"] == UPLOAD_URL


# --- the real HTTP client against a local server -------------------------------------------------


class Recorder(BaseHTTPRequestHandler):
    # Headers kept as the parsed message: HTTP header names are case-insensitive, and
    # urllib re-cases them ("Content-type").
    received: list[tuple[str, str, Message, bytes]] = []
    status = 200

    def _record(self) -> None:
        length = int(self.headers.get("Content-Length") or 0)
        Recorder.received.append((self.command, self.path, self.headers, self.rfile.read(length)))

    stream = False  # True: no Content-Length; the body runs to the end of the connection

    def do_GET(self):  # noqa: N802 (http.server's naming)
        self._record()
        self.send_response(Recorder.status)
        payload = VIDEO_BYTES if Recorder.status == 200 else b'{"error":"nope"}'
        if not Recorder.stream:
            self.send_header("Content-Length", str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)

    def _empty_reply(self):
        self._record()
        self.send_response(Recorder.status)
        self.send_header("Content-Length", "0")
        self.end_headers()

    do_PUT = _empty_reply
    do_POST = _empty_reply

    def log_message(self, *args):
        pass  # keep test output clean


@pytest.fixture
def server() -> Iterator[str]:
    Recorder.received, Recorder.status, Recorder.stream = [], 200, False
    httpd = ThreadingHTTPServer(("127.0.0.1", 0), Recorder)
    thread = threading.Thread(target=httpd.serve_forever, daemon=True)
    thread.start()
    try:
        yield f"http://127.0.0.1:{httpd.server_address[1]}"
    finally:
        httpd.shutdown()
        httpd.server_close()


def test_urllib_client_downloads_puts_and_posts(server, tmp_path):
    client = UrllibHttpClient()
    dest = tmp_path / "video"
    client.download(f"{server}/video?token=a", dest, max_bytes=len(VIDEO_BYTES))
    client.put(f"{server}/tracks?token=b", b"\x1f\x8bgz", {"Content-Type": "application/gzip"})
    client.post_json(f"{server}/callback", {"clipId": "clip-1"}, {CALLBACK_SECRET_HEADER: "s"})

    assert dest.read_bytes() == VIDEO_BYTES
    (get, put, post) = Recorder.received
    assert get[:2] == ("GET", "/video?token=a")
    assert put[:2] == ("PUT", "/tracks?token=b") and put[3] == b"\x1f\x8bgz"
    assert put[2]["Content-Type"] == "application/gzip" and put[2]["Content-Encoding"] is None
    assert post[:2] == ("POST", "/callback") and json.loads(post[3]) == {"clipId": "clip-1"}
    assert post[2]["Content-Type"] == "application/json" and post[2][CALLBACK_SECRET_HEADER] == "s"


def test_urllib_client_raises_on_an_error_status_without_the_url(server, tmp_path):
    Recorder.status = 403
    with pytest.raises(HttpError) as caught:
        UrllibHttpClient().download(f"{server}/video?token=secret", tmp_path / "video", max_bytes=10**6)
    assert caught.value.status == 403
    assert "token=secret" not in str(caught.value)
    assert "nope" in str(caught.value)  # the server's reason helps whoever reads the log


@pytest.mark.parametrize("stream", [False, True], ids=["declared length", "streamed"])
def test_urllib_client_refuses_a_download_over_the_cap(server, tmp_path, stream):
    # Refused from Content-Length when the server declares it, else while streaming.
    Recorder.stream = stream
    dest = tmp_path / "video"
    with pytest.raises(DownloadTooLarge):
        UrllibHttpClient().download(f"{server}/video", dest, max_bytes=len(VIDEO_BYTES) - 1)
    assert not dest.exists()  # no partial file left behind

"""The tracking job behind the Modal service, and its submit endpoint's logic, without Modal.

`modal_app.py` is a thin shell around this module, so everything here is unit-tested
without a Modal account. The tracker never talks to Supabase: the API hands it a signed
download URL for the video, a signed upload URL for the tracks, and a callback URL.

Wire contract (camelCase JSON):
  POST /submit, `Authorization: Bearer $TRACKER_SUBMIT_TOKEN`, body = TrackRequest
    -> 202 {"callId"}; 401 on a missing or wrong token; 400 on an invalid body.
  Tracks: PUT to tracksUploadUrl, gzipped ClipTracks JSON as a gzip FILE
    (`Content-Type: application/gzip`, deliberately no `Content-Encoding`), so Storage
    serves the same bytes back and the reader gunzips them itself (magic `1f 8b`).
  Callback: POST callbackUrl with `x-tracker-secret: $TRACKER_CALLBACK_SECRET`,
    body {"clipId", "status": "ok" | "error", "trackerVersion", "gpuSeconds",
    "stageSeconds", "error"?}. "ok" is sent only after the tracks PUT succeeded.
  Progress: while the job runs, POST the same callbackUrl, same header, body
    {"clipId", "status": "progress", "stage", "fraction"} at most once a second.
    Best-effort: an API that refuses it (an older one answers 400) just gets no more.
    It shares the callback's URL rather than adding a request field because the API
    deploys before the tracker: a new field would be refused by the old tracker
    (extra="forbid"), while an unknown event is harmless to an old API.
"""

import gzip
import hmac
import json
import logging
import tempfile
import time
import urllib.error
import urllib.request
from collections.abc import Awaitable, Callable, Mapping
from pathlib import Path
from typing import Annotated, Any, NamedTuple, Protocol

from pydantic import AfterValidator, Field, TypeAdapter, ValidationError
from pydantic.dataclasses import dataclass

from tracker import TRACKER_VERSION
from tracker.contract import ClipTracks
from tracker.progress import DOWNLOAD, UPLOAD, ProgressFn, ProgressReporter, StageTimer, fan_out
from tracker.track_clip import WIRE_CONFIG, ObjectSpec, TrackingError, check_unique_names, track_clip

logger = logging.getLogger(__name__)

SUBMIT_TOKEN_ENV = "TRACKER_SUBMIT_TOKEN"
CALLBACK_SECRET_ENV = "TRACKER_CALLBACK_SECRET"
CALLBACK_SECRET_HEADER = "x-tracker-secret"
# Not `Content-Encoding: gzip`: Storage would store and replay it, HTTP clients would then
# inflate the body transparently, and a reader that gunzips would get JSON it cannot
# gunzip (or the reverse, depending on the client). A gzip file has one meaning.
TRACKS_HEADERS = {"Content-Type": "application/gzip"}

# Largest upload the job will download. The app records at most 20 s; 20 s of 4K60
# H.264 at ~100 Mbit/s is ~250 MB, so 500 MB is twice the worst real clip. It bounds
# download time and disk, not memory (the file streams to disk; decoded frames have
# their own budget in tracker.track_clip).
MAX_VIDEO_BYTES = 500 * 10**6

# A lost callback leaves the attempt waiting for the API's tracking timeout, so retry a
# few times; the API's callback is idempotent, so a repeat after a lost reply is harmless.
CALLBACK_ATTEMPTS = 3
CALLBACK_FIRST_BACKOFF_SECONDS = 2.0  # then doubles: waits 2 s, then 4 s

# Per socket operation, not per transfer: a slow but moving download is fine.
HTTP_TIMEOUT_SECONDS = 60
DOWNLOAD_CHUNK_BYTES = 1 << 20
# Enough of an error response to see why (Storage returns a short JSON reason).
ERROR_BODY_EXCERPT_CHARS = 300

# Reasons the callback may carry. Short and human-readable: the full traceback is logged here.
DOWNLOAD_FAILED = "could not download the video"
VIDEO_TOO_LARGE = "the video file is too large"
TRACKING_FAILED = "tracking failed"
UPLOAD_FAILED = "could not upload the tracks"

HttpUrl = Annotated[str, Field(pattern=r"^https?://\S+$")]


def _unique_names(objects: list[ObjectSpec]) -> list[ObjectSpec]:
    check_unique_names(objects)
    return objects


@dataclass(config=WIRE_CONFIG, frozen=True)
class TrackRequest:
    clip_id: Annotated[str, Field(min_length=1)]
    video_url: HttpUrl
    tracks_upload_url: HttpUrl
    objects: Annotated[list[ObjectSpec], AfterValidator(_unique_names)]  # from the skill file
    # None for scripts, which poll Storage instead. Required, though: a caller that forgot
    # it would otherwise wait for a callback that never comes.
    callback_url: HttpUrl | None


_TRACK_REQUEST = TypeAdapter(TrackRequest)


def parse_track_request(data: object) -> TrackRequest:
    """camelCase JSON (already decoded) -> TrackRequest. Raises pydantic.ValidationError."""
    return _TRACK_REQUEST.validate_python(data)


def dump_track_request(request: TrackRequest) -> dict[str, Any]:
    return _TRACK_REQUEST.dump_python(request, by_alias=True)


# --- HTTP -------------------------------------------------------------------------------------


class HttpError(Exception):
    """A non-2xx reply. Deliberately carries no URL: signed URLs are credentials."""

    def __init__(self, method: str, status: int, detail: str):
        super().__init__(f"{method} failed with HTTP {status}: {detail}")
        self.status = status


class DownloadTooLarge(Exception):
    """The body is (or announces itself as) larger than the caller's limit."""


class HttpClient(Protocol):
    """Each method raises on a transport error or a non-2xx status."""

    def download(self, url: str, dest: Path, max_bytes: int) -> None:
        """Stream the body to `dest`; DownloadTooLarge (and no file) past `max_bytes`."""
        ...

    def put(self, url: str, body: bytes, headers: Mapping[str, str]) -> None: ...

    def post_json(self, url: str, body: Mapping[str, Any], headers: Mapping[str, str]) -> None: ...


class UrllibHttpClient:
    """Standard library only: three plain requests need no HTTP dependency in the image."""

    def __init__(self, timeout_seconds: float = HTTP_TIMEOUT_SECONDS):
        self._timeout = timeout_seconds

    def download(self, url: str, dest: Path, max_bytes: int) -> None:
        with self._open(urllib.request.Request(url, method="GET")) as response:
            declared = response.headers.get("Content-Length")
            # Refuse up front when the server says how big it is...
            if declared is not None and int(declared) > max_bytes:
                raise DownloadTooLarge(f"the server declares {declared} bytes; the limit is {max_bytes}")
            try:
                # ...and count anyway: a length can be absent (chunked) or wrong.
                received = 0
                with dest.open("wb") as file:
                    while chunk := response.read(DOWNLOAD_CHUNK_BYTES):
                        received += len(chunk)
                        if received > max_bytes:
                            raise DownloadTooLarge(f"more than {max_bytes} bytes")
                        file.write(chunk)
            except BaseException:
                dest.unlink(missing_ok=True)  # never leave a partial file behind
                raise

    def put(self, url: str, body: bytes, headers: Mapping[str, str]) -> None:
        with self._open(urllib.request.Request(url, data=body, method="PUT", headers=dict(headers))):
            pass

    def post_json(self, url: str, body: Mapping[str, Any], headers: Mapping[str, str]) -> None:
        data = json.dumps(body).encode()
        all_headers = {"Content-Type": "application/json", **headers}
        with self._open(urllib.request.Request(url, data=data, method="POST", headers=all_headers)):
            pass

    def _open(self, request: urllib.request.Request):
        try:
            return urllib.request.urlopen(request, timeout=self._timeout)
        except urllib.error.HTTPError as err:
            detail = err.read().decode("utf-8", "replace")[:ERROR_BODY_EXCERPT_CHARS]
            raise HttpError(request.get_method(), err.code, detail or err.reason) from err


# --- the job ----------------------------------------------------------------------------------


class JobFailed(Exception):
    """The job failed and there was no callback to report it to."""


class CallbackFailed(Exception):
    """Every callback attempt failed; the API will time the attempt out."""


class _StageFailed(Exception):
    def __init__(self, reason: str):
        super().__init__(reason)
        self.reason = reason


class TrackFn(Protocol):
    def __call__(self, video: Path, objects: list[ObjectSpec], *, on_progress: ProgressFn) -> ClipTracks: ...


# Given a send function, a started progress listener (or None to report no progress).
StartReporter = Callable[[Callable[[str, float], None]], ProgressReporter]


def start_progress_reporter(send: Callable[[str, float], None]) -> ProgressReporter:
    return ProgressReporter(send).start()


PROGRESS_STATUS = "progress"


def run_job(
    request: TrackRequest,
    http: HttpClient,
    *,
    callback_secret: str,
    track: TrackFn = track_clip,
    clock: Callable[[], float] = time.monotonic,
    sleep: Callable[[float], None] = time.sleep,
    start_reporter: StartReporter | None = start_progress_reporter,
) -> dict[str, Any]:
    """Download the video, track it, PUT the gzipped tracks, then POST the callback.

    Never sends "ok" unless the PUT succeeded. With no callback URL, a failure raises
    JobFailed (the caller polls Storage and would otherwise only ever see a timeout).
    Returns the report the callback carries, so a caller with no callback URL (a script
    calling the Modal function directly) still learns `gpuSeconds` and `stageSeconds`.
    Progress goes to the callback URL while the job runs (none without one, or with
    `start_reporter=None`).
    """
    if request.callback_url is not None and not callback_secret:
        raise RuntimeError(f"{CALLBACK_SECRET_ENV} is not set; the callback could not be authenticated")
    timer = StageTimer(clock)
    reporter = None
    if request.callback_url is not None and start_reporter is not None:
        reporter = start_reporter(_progress_sender(http, request.clip_id, request.callback_url, callback_secret))
    on_progress = fan_out(timer, reporter)
    error: str | None = None
    try:
        _track_and_upload(request, http, track, on_progress)
    except _StageFailed as failure:
        logger.error("clip %s: %s", request.clip_id, failure.reason, exc_info=failure.__cause__)
        error = failure.reason
    finally:
        timer.stop()
        if reporter is not None:
            reporter.close()  # before the callback, so no progress lands after it
    # Wall-clock seconds this function ran, which is what the GPU container is billed for
    # (the API sums these for the usage report).
    gpu_seconds = timer.total_seconds()
    stage_seconds = timer.seconds()
    logger.info("clip %s: %s in %.1fs %s", request.clip_id, error or "ok", gpu_seconds, stage_seconds)

    if request.callback_url is None and error is not None:
        raise JobFailed(error)
    body: dict[str, Any] = {
        "clipId": request.clip_id,
        "status": "error" if error else "ok",
        "trackerVersion": TRACKER_VERSION,
        "gpuSeconds": gpu_seconds,
        "stageSeconds": stage_seconds,
    }
    if error is not None:
        body["error"] = error
    if request.callback_url is not None:
        _post_callback(http, request.callback_url, body, callback_secret, sleep)
    return body


def _progress_sender(http: HttpClient, clip_id: str, url: str, secret: str) -> Callable[[str, float], None]:
    headers = {CALLBACK_SECRET_HEADER: secret}

    def send(stage: str, fraction: float) -> None:
        http.post_json(url, {"clipId": clip_id, "status": PROGRESS_STATUS, "stage": stage, "fraction": fraction}, headers)

    return send


def _track_and_upload(request: TrackRequest, http: HttpClient, track: TrackFn, on_progress: ProgressFn) -> None:
    # The upload is deleted with this directory however the job ends: user videos are not kept.
    with tempfile.TemporaryDirectory(prefix="tracker-") as workdir:
        video = Path(workdir) / "video"
        on_progress(DOWNLOAD, 0, 1)
        try:
            http.download(request.video_url, video, max_bytes=MAX_VIDEO_BYTES)
        except DownloadTooLarge as err:
            raise _StageFailed(VIDEO_TOO_LARGE) from err
        except Exception as err:
            raise _StageFailed(DOWNLOAD_FAILED) from err
        on_progress(DOWNLOAD, 1, 1)
        try:
            tracks = track(video, list(request.objects), on_progress=on_progress)
            # mtime=0: the same tracks always gzip to the same bytes.
            payload = gzip.compress(tracks.model_dump_json(by_alias=True).encode(), mtime=0)
        except TrackingError as err:
            raise _StageFailed(str(err)) from err
        except Exception as err:
            raise _StageFailed(TRACKING_FAILED) from err
    on_progress(UPLOAD, 0, 1)
    try:
        http.put(request.tracks_upload_url, payload, TRACKS_HEADERS)
    except Exception as err:
        raise _StageFailed(UPLOAD_FAILED) from err
    on_progress(UPLOAD, 1, 1)


def _post_callback(
    http: HttpClient, url: str, body: dict[str, Any], secret: str, sleep: Callable[[float], None]
) -> None:
    headers = {CALLBACK_SECRET_HEADER: secret}
    for attempt in range(1, CALLBACK_ATTEMPTS + 1):
        try:
            http.post_json(url, body, headers)
            return
        except Exception as err:
            if attempt == CALLBACK_ATTEMPTS:
                raise CallbackFailed(
                    f"clip {body['clipId']}: callback failed {CALLBACK_ATTEMPTS} times; last error: {err}"
                ) from err
            backoff = CALLBACK_FIRST_BACKOFF_SECONDS * 2 ** (attempt - 1)
            logger.warning(
                "clip %s: callback attempt %d/%d failed (%s); retrying in %.0fs",
                body["clipId"], attempt, CALLBACK_ATTEMPTS, err, backoff,
            )
            sleep(backoff)


# --- the submit endpoint ----------------------------------------------------------------------


class SubmitResponse(NamedTuple):
    status: int
    body: dict[str, Any]


UNAUTHORIZED = SubmitResponse(401, {"error": "unauthorized"})


def bearer_token_matches(authorization: str | None, expected: str) -> bool:
    if not authorization:
        return False
    scheme, _, token = authorization.partition(" ")
    if scheme.lower() != "bearer" or not token:
        return False
    # Constant time: a byte-by-byte compare would leak how much of a guess was right.
    return hmac.compare_digest(token.encode(), expected.encode())


def describe_validation_error(err: ValidationError) -> str:
    # Field paths and messages only: pydantic's default text echoes the input, which
    # carries signed URLs.
    return "; ".join(
        f"{'.'.join(str(part) for part in issue['loc']) or 'body'}: {issue['msg']}" for issue in err.errors()
    )


async def handle_submit(
    authorization: str | None,
    raw_body: bytes,
    *,
    expected_token: str,
    spawn: Callable[[dict[str, Any]], Awaitable[str]],
) -> SubmitResponse:
    """Authorize, validate, then start the job without waiting. `spawn` returns the call id."""
    if not expected_token:
        # An empty token would make every request's check meaningless: refuse to serve.
        raise RuntimeError(f"{SUBMIT_TOKEN_ENV} is not set")
    # Authorize before reading the body, so an unauthenticated caller learns nothing.
    if not bearer_token_matches(authorization, expected_token):
        return UNAUTHORIZED
    try:
        request = parse_track_request(json.loads(raw_body))
    except (UnicodeDecodeError, json.JSONDecodeError):
        return SubmitResponse(400, {"error": "body is not JSON"})
    except ValidationError as err:
        return SubmitResponse(400, {"error": describe_validation_error(err)})
    call_id = await spawn(dump_track_request(request))
    return SubmitResponse(202, {"callId": call_id})

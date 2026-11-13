"""Run one clip on the DEPLOYED tracker by calling its `track` function directly.

For scripts (scripts/trackReferences.ts), not the app: it skips the HTTP `submit` endpoint and
its token, because `modal` authenticates as the logged-in workspace member. Every call bills
GPU time (docs/DEPLOYMENT.md § Modal budget).

Reads one camelCase TrackRequest from stdin, never argv: the signed URLs in it are
credentials, and a command line shows up in `ps` and shell history. `callbackUrl` must be
null; the job's report comes back as the return value instead. Prints one JSON line on
stdout, only on success:
{"report": {clipId, status, trackerVersion, gpuSeconds, stageSeconds}, "wallSeconds": <seconds, rounded>}.

The call is spawned and waited on for at most WAIT_TIMEOUT_SECONDS. On a timeout, Ctrl-C,
SIGTERM or any other error it is cancelled (containers terminated), so a killed script does not
leave a GPU container billing until the server's own timeout. A failure is one stderr line and
a non-zero exit.

  uv run python call_track.py < request.json
"""

import json
import re
import signal
import sys
import time
from collections.abc import Callable
from typing import Any

import modal
import modal.exception
from pydantic import ValidationError

# modal_app imports only `modal` and the standard library, so this import is cheap and keeps
# the wait bound derived from the server timeout instead of duplicated.
from modal_app import TRACK_TIMEOUT_SECONDS
from tracker.service import JobFailed, describe_validation_error, dump_track_request, parse_track_request

APP_NAME = "skill-issue-tracker"  # modal_app.APP_NAME (tests pin the two together)
FUNCTION_NAME = "track"  # modal_app.track

# A little above the server's own timeout, so a job the server times out reports that error
# instead of this caller giving up first.
WAIT_GRACE_SECONDS = 60
WAIT_TIMEOUT_SECONDS = TRACK_TIMEOUT_SECONDS + WAIT_GRACE_SECONDS
EXIT_FAILURE = 1

RemoteFn = Callable[[dict[str, Any]], dict[str, Any]]


class BadRequest(ValueError):
    """The request would fail on the server; refused here, before any GPU is billed."""


class Terminated(Exception):
    """Raised by the SIGTERM handler so `except`/`finally` blocks run (and cancel the call)."""


def call_track(raw: object, remote: RemoteFn, clock: Callable[[], float] = time.monotonic) -> dict[str, Any]:
    try:
        request = parse_track_request(raw)
    except ValidationError as err:
        # describe_validation_error never echoes the input (it carries signed URLs).
        raise BadRequest(describe_validation_error(err)) from None
    if request.callback_url is not None:
        raise BadRequest("callbackUrl must be null: this caller reads the returned report instead")
    started = clock()
    report = remote(dump_track_request(request))
    return {"report": report, "wallSeconds": round(clock() - started, 1)}


def _raise_terminated(signum: int, frame: object) -> None:
    raise Terminated("terminated by SIGTERM")


def spawn_and_wait(function: Any, payload: dict[str, Any], timeout: float = WAIT_TIMEOUT_SECONDS) -> dict[str, Any]:
    """Spawn one call and wait at most `timeout`; cancel it on any failure or interruption."""
    # Bound before the try: SIGTERM can land while spawn() is running. If it lands after the
    # server accepted the input but before spawn() returns, no handle exists to cancel (the
    # SDK offers none); that window is one RPC wide and the server timeout still bounds it.
    call = None
    try:
        call = function.spawn(payload)
        return call.get(timeout=timeout)
    except BaseException:
        if call is not None:
            # terminate_containers: this function runs one input per container, so stopping
            # the container is what actually stops the spend.
            try:
                call.cancel(terminate_containers=True)
            except Exception as cancel_err:  # noqa: BLE001 - report it, but keep the original error
                print(f"warning: could not cancel the Modal call: {type(cancel_err).__name__}", file=sys.stderr)
        raise


URL_PATTERN = re.compile(r"https?://\S+")


def _failure_line(err: Exception) -> str:
    """One stderr line for a failed remote call.

    JobFailed carries a fixed, client-safe reason (service.py builds it from a constant or a
    TrackingError message: never a URL or a request field), so it is the one message worth
    printing. Any other exception can carry a signed URL in its text, so only its type is shown.
    The reason is still collapsed to one line and URL-redacted as defence in depth.
    """
    if isinstance(err, JobFailed):
        reason = URL_PATTERN.sub("[URL redacted]", " ".join(str(err).split()))
        return f"error: tracking call failed (JobFailed: {reason})"
    return f"error: tracking call failed ({type(err).__name__})"


def run(
    raw: object,
    lookup: Callable[[str, str], Any] = modal.Function.from_name,
    timeout: float = WAIT_TIMEOUT_SECONDS,
) -> int:
    """Validate, call, print. Returns the exit code; never raises for an expected failure."""
    try:
        function = lookup(APP_NAME, FUNCTION_NAME)
        result = call_track(raw, lambda payload: spawn_and_wait(function, payload, timeout))
    except BadRequest as err:
        print(f"error: {err}", file=sys.stderr)
        return EXIT_FAILURE
    # The SDK's get(timeout=) raises the builtin TimeoutError; a server-side timeout raises
    # modal.exception.FunctionTimeoutError (a modal TimeoutError, not the builtin).
    except (TimeoutError, modal.exception.TimeoutError):
        print(f"error: no result within {timeout:g} s; the Modal call was cancelled", file=sys.stderr)
        return EXIT_FAILURE
    except (KeyboardInterrupt, Terminated) as err:
        print(f"error: interrupted ({type(err).__name__}); the Modal call was cancelled", file=sys.stderr)
        return EXIT_FAILURE
    except Exception as err:  # noqa: BLE001 - _failure_line prints a message only for JobFailed
        print(_failure_line(err), file=sys.stderr)
        return EXIT_FAILURE
    print(json.dumps(result))
    return 0


def run_stdin(stream: Any, lookup: Callable[[str, str], Any] = modal.Function.from_name) -> int:
    """Read the request from `stream` inside the same one-line-failure handling as `run`."""
    try:
        raw = json.load(stream)
    except json.JSONDecodeError:
        print("error: stdin is not valid JSON", file=sys.stderr)
        return EXIT_FAILURE
    except (KeyboardInterrupt, Terminated) as err:
        print(f"error: interrupted ({type(err).__name__}) while reading stdin", file=sys.stderr)
        return EXIT_FAILURE
    return run(raw, lookup)


def main() -> None:
    signal.signal(signal.SIGTERM, _raise_terminated)
    sys.exit(run_stdin(sys.stdin))


if __name__ == "__main__":
    main()

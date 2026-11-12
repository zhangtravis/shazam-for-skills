"""Run one clip on the DEPLOYED tracker by calling its `track` function directly.

For scripts (scripts/liveTrackClips.ts), not the app: it skips the HTTP `submit` endpoint and
its token, because `modal` authenticates as the logged-in workspace member. Every call bills
GPU time (docs/DEPLOYMENT.md § Modal budget).

Reads one camelCase TrackRequest from stdin, never argv: the signed URLs in it are
credentials, and a command line shows up in `ps` and shell history. `callbackUrl` must be
null; the job's report comes back as the return value instead. Prints one JSON line:
{"report": {clipId, status, trackerVersion, gpuSeconds}, "wallSeconds": <seconds, rounded>}.

  uv run python call_track.py < request.json
"""

import json
import sys
import time
from collections.abc import Callable
from typing import Any

import modal
from pydantic import ValidationError

from tracker.service import describe_validation_error, dump_track_request, parse_track_request

APP_NAME = "skill-issue-tracker"  # modal_app.APP_NAME (tests pin the two together)
FUNCTION_NAME = "track"  # modal_app.track

RemoteFn = Callable[[dict[str, Any]], dict[str, Any]]


class BadRequest(ValueError):
    """The request would fail on the server; refused here, before any GPU is billed."""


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


def main() -> None:
    track = modal.Function.from_name(APP_NAME, FUNCTION_NAME)
    print(json.dumps(call_track(json.load(sys.stdin), track.remote)))


if __name__ == "__main__":
    main()

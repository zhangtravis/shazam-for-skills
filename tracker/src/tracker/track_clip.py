"""Track one clip: the body on every frame, plus each object the skill names, as ClipTracks.

The one entry point for both the server (tracker.service) and the CLI, so what Task 5
measures and what the server runs are the same code.
"""

import logging
import os
import time
from collections.abc import Callable
from pathlib import Path
from typing import Annotated

import av
from pydantic import ConfigDict, Field
from pydantic.alias_generators import to_camel
from pydantic.dataclasses import dataclass

from tracker import TRACKER_VERSION
from tracker.body_mediapipe import track_body
from tracker.contract import ClipTracks, ObjectObservation, VideoMeta
from tracker.objects import TRACKER_FOR_KIND, ObjectTracker, get_object_tracker
from tracker.video import frames, probe

logger = logging.getLogger(__name__)

# The server image sets this (a non-editable install has no source checkout to find).
POSE_MODEL_ENV = "TRACKER_POSE_MODEL"
SOURCE_CHECKOUT_POSE_MODEL = Path(__file__).resolve().parents[2] / "models" / "pose_landmarker_full.task"

# Object names are identifiers, as skill files declare them (skill-registry validates the
# same rule); they become keys of ClipTracks.objects.
OBJECT_NAME_PATTERN = r"^[a-z][a-zA-Z0-9]*$"

# Same settings as tracker.contract: camelCase on the wire, snake_case in Python.
WIRE_CONFIG = ConfigDict(alias_generator=to_camel, populate_by_name=True, extra="forbid")


@dataclass(config=WIRE_CONFIG, frozen=True)
class ObjectSpec:
    """One thing to track, as the skill file names it: `ball` / "tennis ball"."""

    name: Annotated[str, Field(pattern=OBJECT_NAME_PATTERN)]
    prompt: Annotated[str, Field(min_length=1)]


class TrackingError(Exception):
    """A failure whose message is safe to hand to the API: no paths, no library internals.

    The underlying error is chained (`raise ... from err`) for the server's logs.
    """


def pose_model_path() -> Path:
    raw = os.environ.get(POSE_MODEL_ENV)
    return Path(raw) if raw else SOURCE_CHECKOUT_POSE_MODEL


def tracker_name_for(object_name: str) -> str:
    return TRACKER_FOR_KIND.get(object_name, TRACKER_FOR_KIND["default"])


def check_unique_names(objects: list[ObjectSpec]) -> None:
    seen: set[str] = set()
    for spec in objects:
        # Tracks are keyed by name: a repeat would silently overwrite the first.
        if spec.name in seen:
            raise ValueError(f"duplicate object name {spec.name!r}")
        seen.add(spec.name)


def track_clip(
    video: Path,
    objects: list[ObjectSpec],
    *,
    pose_model: Path | None = None,
    get_tracker: Callable[[str], ObjectTracker] | None = None,
) -> ClipTracks:
    """Body landmarks and one entry per frame per object, validated against the contract.

    Raises TrackingError for a video that cannot be decoded or an object tracker that is
    not installed here; anything else is an unexpected failure and propagates as is.
    """
    check_unique_names(objects)
    try:
        meta = probe(video)
    except (OSError, ValueError, av.error.FFmpegError) as err:
        raise TrackingError("the video could not be decoded") from err

    started = time.monotonic()
    body = track_body(video, pose_model or pose_model_path())
    logger.info("body: %d frames in %.1fs", len(body), time.monotonic() - started)

    object_tracks = _track_objects(video, objects, get_tracker or get_object_tracker)
    return ClipTracks.model_validate(
        {
            "formatVersion": 1,
            "trackerVersion": TRACKER_VERSION,
            "video": VideoMeta(
                width=meta.width,
                height=meta.height,
                fps=meta.fps,
                # The decoded count is the truth every track must match exactly.
                frame_count=len(body),
                duration_ms=meta.duration_ms,
            ),
            "body": body,
            "objects": object_tracks,
        }
    )


def _track_objects(
    video: Path, objects: list[ObjectSpec], get_tracker: Callable[[str], ObjectTracker]
) -> dict[str, list[ObjectObservation | None]]:
    if not objects:
        return {}
    # Object trackers take the whole clip at once (SAM 3 tracks across frames; TrackNet
    # reads three in a row), so the clip is held in memory once and shared by all of them.
    # Body tracking streams its own decode above, keeping the two paths independent.
    decoded = list(frames(video))
    tracks: dict[str, list[ObjectObservation | None]] = {}
    for spec in objects:
        tracker_name = tracker_name_for(spec.name)
        started = time.monotonic()
        try:
            tracks[spec.name] = get_tracker(tracker_name).track(decoded, spec.prompt)
        except (FileNotFoundError, ImportError) as err:
            # Weights are baked into the image and libraries installed with it; either
            # missing means this deployment cannot serve the object. Say which, loudly.
            raise TrackingError(
                f"object tracker {tracker_name!r} for {spec.name!r} is not available on this server"
            ) from err
        logger.info("%s (%s): %d frames in %.1fs", spec.name, tracker_name, len(decoded), time.monotonic() - started)
    return tracks

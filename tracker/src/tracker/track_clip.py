"""Track one clip: the body on every frame, plus each object the skill names, as ClipTracks.

The one entry point for both the server (tracker.service) and the CLI, so what Task 5
measures and what the server runs are the same code.
"""

import contextlib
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
from tracker.body_mediapipe import track_body, track_body_frames
from tracker.contract import ClipTracks, ObjectObservation, VideoMeta
from tracker.objects import TRACKER_FOR_KIND, ObjectTracker, get_object_tracker
from tracker.objects.base import MultiPromptTracker, PreloadableTracker
from tracker.progress import BODY, DECODE, LOAD, OBJECTS, ProgressFn, ignore_progress
from tracker.video import DecodedFrame, capped_size, frames, probe

logger = logging.getLogger(__name__)

# The server image sets this (a non-editable install has no source checkout to find).
POSE_MODEL_ENV = "TRACKER_POSE_MODEL"
SOURCE_CHECKOUT_POSE_MODEL = Path(__file__).resolve().parents[2] / "models" / "pose_landmarker_full.task"

# Every frame is decoded for tracking at most this long on its long edge (area-averaged,
# aspect kept). A 4K frame is 25 MB in memory, 1920x1080 is 6.2 MB, and the models see no
# more than this anyway: OWLv2 pads each frame to 960x960, SAM 3 works at 1008, TrackNet
# at 512x288, MediaPipe at 256. Coordinates are normalized, so the contract is
# unchanged, and VideoMeta keeps the source's display size. References go through this
# same function, so attempts and references are still measured by one instrument.
MAX_TRACKING_LONG_EDGE = 1920

# Object trackers hold every decoded frame at once, so a clip is refused up front when
# its frames would not fit; otherwise the container is OOM-killed mid-job and sends no
# callback. The budget comes from the track container's host memory:
#   16 GiB requested (modal_app.TRACK_MEMORY_MIB; tests/test_modal_app.py pins the two)
#   - 3.1 GB everything but the frames, measured on the CPU stand-in run (an upper bound:
#     that run also held OWLv2's weights and activations in host RAM)
#   - ~1.9 GB headroom for what that run could not show: CUDA's host-side allocations,
#     the tracks JSON and its gzip, allocator fragmentation
#   = about 12.2 GB of frames: 65 s of 1080p30, 32 s of 1080p60 or of 4K60 (decoded at 1920).
CONTAINER_MEMORY_BYTES = 16 * 2**30
NON_FRAME_MEMORY_BYTES = 5 * 10**9
DECODED_FRAMES_BUDGET_BYTES = CONTAINER_MEMORY_BYTES - NON_FRAME_MEMORY_BYTES
RGB_CHANNELS = 3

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


def estimated_decoded_bytes(width: int, height: int, frame_count: int) -> int:
    """Memory the whole clip takes once decoded for tracking (RGB uint8 at the capped size)."""
    capped_width, capped_height = capped_size(width, height, MAX_TRACKING_LONG_EDGE)
    return capped_width * capped_height * RGB_CHANNELS * frame_count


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
    on_progress: ProgressFn | None = None,
) -> ClipTracks:
    """Body landmarks and one entry per frame per object, validated against the contract.

    `on_progress(stage, done, total)` hears the decode, body and objects stages as they go.
    Raises TrackingError for a video that cannot be decoded, one whose frames would not
    fit in memory, or an object tracker that is not installed here; anything else is an
    unexpected failure and propagates as is.
    """
    report = on_progress or ignore_progress
    check_unique_names(objects)
    try:
        meta = probe(video)
    except (OSError, ValueError, av.error.FFmpegError) as err:
        raise TrackingError("the video could not be decoded") from err
    if objects:
        _check_frames_fit(meta.width, meta.height, meta.frame_count)

    model = pose_model or pose_model_path()
    started = time.monotonic()
    if objects:
        # Object trackers need the whole clip in memory anyway (track_clip checked it
        # fits), so it is decoded ONCE and shared with the body tracker. Decoding is the
        # costliest part of body tracking: 89 ms a frame for 4K on the A10's host.
        decoded = _decode_all(video, meta.frame_count, report)
        report(BODY, 0, len(decoded))
        body = track_body_frames(decoded, model, on_frame=lambda done: report(BODY, done, len(decoded)))
    else:
        # Nothing else needs the frames: stream them, never holding the clip.
        decoded = []
        report(BODY, 0, meta.frame_count)
        body = track_body(
            video, model, max_long_edge=MAX_TRACKING_LONG_EDGE, on_frame=lambda done: report(BODY, done, meta.frame_count)
        )
    logger.info("decode and body: %d frames in %.1fs", len(body), time.monotonic() - started)

    object_tracks = _track_objects(decoded, objects, get_tracker or get_object_tracker, report)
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


def _decode_all(video: Path, estimated_count: int, report: ProgressFn) -> list[DecodedFrame]:
    report(DECODE, 0, estimated_count)
    decoded: list[DecodedFrame] = []
    for frame in frames(video, max_long_edge=MAX_TRACKING_LONG_EDGE):
        decoded.append(frame)
        report(DECODE, len(decoded), estimated_count)
    return decoded


def _check_frames_fit(width: int, height: int, frame_count: int) -> None:
    needed = estimated_decoded_bytes(width, height, frame_count)
    if needed > DECODED_FRAMES_BUDGET_BYTES:
        detail = (
            f"{frame_count} frames of {width}x{height} need {needed / 1e9:.1f} GB decoded; "
            f"the budget is {DECODED_FRAMES_BUDGET_BYTES / 1e9:.1f} GB"
        )
        # The numbers go to the server log (as the cause); the API gets the short reason.
        raise TrackingError("the video is too long to track") from ValueError(detail)


def _track_objects(
    decoded: list[DecodedFrame],
    objects: list[ObjectSpec],
    get_tracker: Callable[[str], ObjectTracker],
    report: ProgressFn,
) -> dict[str, list[ObjectObservation | None]]:
    if not objects:
        return {}
    # Objects routed to the same tracker share one pass when the tracker can score
    # several prompts at once (OWLv2: ball and racket cost one image encoding, not two).
    by_tracker: dict[str, list[ObjectSpec]] = {}
    for spec in objects:
        by_tracker.setdefault(tracker_name_for(spec.name), []).append(spec)
    passes = [(name, _build(name, specs[0].name, get_tracker), specs) for name, specs in by_tracker.items()]
    _preload(passes, report)
    total_units = sum(len(decoded) * _pass_count(tracker, specs) for _, tracker, specs in passes)

    tracks: dict[str, list[ObjectObservation | None]] = {}
    done_units = 0
    report(OBJECTS, 0, total_units)
    for tracker_name, tracker, specs in passes:
        started = time.monotonic()
        names = ", ".join(spec.name for spec in specs)
        with _tracker_availability(tracker_name, names):
            results = _run_pass(tracker, specs, decoded, lambda done, before=done_units: report(OBJECTS, before + done, total_units))
        for spec, track in zip(specs, results, strict=True):
            tracks[spec.name] = track
        done_units += len(decoded) * _pass_count(tracker, specs)
        report(OBJECTS, done_units, total_units)
        logger.info("%s (%s): %d frames in %.1fs", names, tracker_name, len(decoded), time.monotonic() - started)
    return tracks


def _preload(passes: list[tuple[str, ObjectTracker, list[ObjectSpec]]], report: ProgressFn) -> None:
    """Load every preloadable tracker's weights as the LOAD stage (a no-op when already loaded)."""
    preloadable = [(name, tracker, specs) for name, tracker, specs in passes if isinstance(tracker, PreloadableTracker)]
    if not preloadable:
        return
    started = time.monotonic()
    report(LOAD, 0, len(preloadable))
    for loaded, (name, tracker, specs) in enumerate(preloadable, start=1):
        with _tracker_availability(name, ", ".join(spec.name for spec in specs)):
            tracker.load()
        report(LOAD, loaded, len(preloadable))
    logger.info("load: %s in %.1fs", ", ".join(name for name, _, _ in preloadable), time.monotonic() - started)


def _build(tracker_name: str, object_name: str, get_tracker: Callable[[str], ObjectTracker]) -> ObjectTracker:
    with _tracker_availability(tracker_name, object_name):
        return get_tracker(tracker_name)


def _pass_count(tracker: ObjectTracker, specs: list[ObjectSpec]) -> int:
    return 1 if isinstance(tracker, MultiPromptTracker) else len(specs)


def _run_pass(
    tracker: ObjectTracker, specs: list[ObjectSpec], decoded: list[DecodedFrame], on_frames_done: Callable[[int], None]
) -> list[list[ObjectObservation | None]]:
    if isinstance(tracker, MultiPromptTracker):
        return tracker.track_prompts(decoded, [spec.prompt for spec in specs], on_frames_done=on_frames_done)
    results = []
    for index, spec in enumerate(specs):
        results.append(tracker.track(decoded, spec.prompt))
        on_frames_done((index + 1) * len(decoded))
    return results


@contextlib.contextmanager
def _tracker_availability(tracker_name: str, object_names: str):
    try:
        yield
    except (FileNotFoundError, ImportError) as err:
        # Weights are baked into the image and libraries installed with it; either
        # missing means this deployment cannot serve the object. Say which, loudly.
        raise TrackingError(
            f"object tracker {tracker_name!r} for {object_names} is not available on this server"
        ) from err

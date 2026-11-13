"""Video decoding: display-orientation frames with true presentation timestamps.

Two traps this module exists to close, both from real phone footage:

1. iPhone portrait clips are stored landscape plus a rotation (display matrix).
   A player shows them upright; a naive decoder hands back the sideways pixels,
   and every normalized landmark would then be in the wrong frame of reference.
   We rotate each frame, and `probe()` reports the dimensions AFTER rotation.
2. Variable-frame-rate and slow-motion clips have uneven frame spacing, so
   `index / fps` names the wrong instant. Timestamps come from each frame's
   presentation timestamp, rebased so the first is 0.
"""

from collections.abc import Iterator
from dataclasses import dataclass
from pathlib import Path

import av
import cv2
import numpy as np

MS_PER_SECOND = 1000.0
QUARTER_TURN_DEGREES = 90


@dataclass(frozen=True)
class VideoMeta:
    width: int  # after display rotation
    height: int  # after display rotation
    fps: float
    frame_count: int
    duration_ms: float


@dataclass
class DecodedFrame:
    index: int
    timestamp_ms: float
    rgb: np.ndarray  # H x W x 3 uint8, display orientation, C-contiguous


def _open(path: Path) -> av.container.InputContainer:
    if not Path(path).exists():
        raise FileNotFoundError(f"cannot open video: {path}")
    try:
        return av.open(str(path))
    except av.error.FFmpegError as err:
        raise FileNotFoundError(f"cannot open video: {path} ({err})") from err


def _quarter_turns(rotation_degrees: int) -> int:
    """Counter-clockwise quarter turns for a display-matrix rotation.

    Fails loudly on a non-right-angle matrix: silently ignoring it would feed
    the pose model skewed footage and nothing downstream could tell.
    """
    if rotation_degrees % QUARTER_TURN_DEGREES != 0:
        raise ValueError(f"unsupported display rotation: {rotation_degrees} degrees")
    return (rotation_degrees // QUARTER_TURN_DEGREES) % 4


def _frame_turns(frame: av.VideoFrame) -> int:
    return _quarter_turns(int(frame.rotation or 0))


def _timestamp_ms(frame: av.VideoFrame) -> float:
    if frame.pts is None or frame.time_base is None:
        raise ValueError("decoded frame has no presentation timestamp")
    return float(frame.pts * frame.time_base * MS_PER_SECOND)


def probe(path: Path) -> VideoMeta:
    """Dimensions (post-rotation), fps, exact frame count and duration.

    The frame count comes from demuxed packets rather than container metadata,
    which is wrong on some encoders; the contract needs it to equal the number
    of body frames exactly.
    """
    with _open(path) as container:
        stream = container.streams.video[0]
        width, height = stream.codec_context.width, stream.codec_context.height
        # Peek the first decoded frame for the rotation: side data lives on frames.
        first = next(container.decode(stream), None)
        if first is None:
            raise ValueError(f"no video frames in {path}")
        if _frame_turns(first) % 2 == 1:
            width, height = height, width
    with _open(path) as container:
        stream = container.streams.video[0]
        fps = float(stream.average_rate or stream.guessed_rate or 0)
        starts, ends = [], []
        for packet in container.demux(stream):
            if packet.pts is None:
                continue
            start = float(packet.pts * packet.time_base * MS_PER_SECOND)
            duration = float((packet.duration or 0) * packet.time_base * MS_PER_SECOND)
            starts.append(start)
            ends.append(start + duration)
        if not starts:
            raise ValueError(f"no video frames in {path}")
        frame_count = len(starts)
        # Packets with no duration (some VFR muxers): fall back to one nominal frame.
        last_end = max(ends) if max(ends) > max(starts) else max(starts) + (MS_PER_SECOND / fps if fps else 0)
        return VideoMeta(
            width=width,
            height=height,
            fps=fps,
            frame_count=frame_count,
            duration_ms=last_end - min(starts),
        )


def capped_size(width: int, height: int, max_long_edge: int | None) -> tuple[int, int]:
    """(width, height) scaled down, aspect kept, so the long edge is at most `max_long_edge`.

    Unchanged when already within the cap or when there is no cap.
    """
    long_edge = max(width, height)
    if max_long_edge is None or long_edge <= max_long_edge:
        return width, height
    scale = max_long_edge / long_edge
    return max(1, round(width * scale)), max(1, round(height * scale))


def _downscale(rgb: np.ndarray, max_long_edge: int) -> np.ndarray:
    height, width = rgb.shape[:2]
    target = capped_size(width, height, max_long_edge)
    if target == (width, height):
        return rgb
    # Area averaging: each output pixel is the mean of the input pixels it covers, the
    # standard choice for shrinking (no aliasing, no ringing).
    return cv2.resize(rgb, target, interpolation=cv2.INTER_AREA)


def frames(path: Path, max_long_edge: int | None = None) -> Iterator[DecodedFrame]:
    """Yield every frame in presentation order, upright, with rebased timestamps.

    With `max_long_edge`, frames larger than that on their long (upright) edge are
    shrunk to it, aspect kept. Normalized coordinates are unaffected; `probe()` still
    reports the source size.
    """
    with _open(path) as container:
        stream = container.streams.video[0]
        origin_ms: float | None = None
        for index, frame in enumerate(container.decode(stream)):
            timestamp = _timestamp_ms(frame)
            if origin_ms is None:
                origin_ms = timestamp
            rgb = frame.to_ndarray(format="rgb24")
            turns = _frame_turns(frame)
            if turns:
                rgb = np.rot90(rgb, k=turns)  # rot90 is counter-clockwise
            if max_long_edge is not None:
                rgb = _downscale(rgb, max_long_edge)
            # Always packed rows. FFmpeg pads each row to its alignment, so for widths
            # like 1080 (3240 bytes, padded to 3264) to_ndarray returns a strided view,
            # and MediaPipe reads mp.Image data as packed rows: it saw noise and found
            # no person (2026-11-13). A no-op when the array is already contiguous.
            rgb = np.ascontiguousarray(rgb)
            yield DecodedFrame(index=index, timestamp_ms=timestamp - origin_ms, rgb=rgb)

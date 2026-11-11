"""Shared fixtures: synthetic videos written with PyAV, and the model path."""

from fractions import Fraction
from pathlib import Path

import av
import numpy as np
import pytest

TRACKER_ROOT = Path(__file__).resolve().parent.parent
MODEL_PATH = TRACKER_ROOT / "models" / "pose_landmarker_full.task"
# PyAV rejects pts at a coarser time base than the codec's frame rate, so write
# at millisecond resolution: pts values below ARE milliseconds.
MS_TIME_BASE = Fraction(1, 1000)


def write_video(
    path: Path,
    frames: list[np.ndarray],
    pts_ms: list[int],
    rotation_degrees: int | None = None,
) -> Path:
    """Encode `frames` (RGB uint8 HxWx3) at the given presentation times."""
    with av.open(str(path), "w") as container:
        stream = container.add_stream("libx264", rate=30)
        stream.height, stream.width = frames[0].shape[:2]
        stream.pix_fmt = "yuv420p"
        stream.time_base = MS_TIME_BASE
        # No B-frames: packet order then equals presentation order, so we can
        # stamp the exact requested time onto each packet below.
        stream.codec_context.options = {"bf": "0"}
        if rotation_degrees is not None:
            stream.set_display_rotation(rotation_degrees)
        packets = []
        for i, rgb in enumerate(frames):
            frame = av.VideoFrame.from_ndarray(rgb, format="rgb24")
            frame.pts = i  # the encoder regrids pts onto its frame rate, so restamp after
            packets.extend(stream.encode(frame))
        packets.extend(stream.encode())
        assert len(packets) == len(pts_ms)
        for packet, pts in zip(packets, pts_ms):
            packet.time_base = MS_TIME_BASE
            packet.pts = packet.dts = pts
            container.mux(packet)
    return path


@pytest.fixture
def model_path() -> Path:
    if not MODEL_PATH.exists():
        pytest.skip(f"pose model absent at {MODEL_PATH}; run `npm run fetch-model --workspace scripts`")
    return MODEL_PATH

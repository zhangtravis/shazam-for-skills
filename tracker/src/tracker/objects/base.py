"""The interface every object tracker meets, plus the box rules they share.

Every adapter returns exactly one entry per input frame: an `ObjectObservation`
in coordinates normalized to the display frame, or `None` when the object was
not seen (nothing detected, or detected below `MIN_CONFIDENCE`).
"""

import logging
import math
import os
from collections.abc import Callable, Sequence
from pathlib import Path
from typing import Protocol, runtime_checkable

import numpy as np

from tracker.contract import ObjectObservation
from tracker.video import DecodedFrame

logger = logging.getLogger(__name__)

# Every tracker's own floor. Deliberately far below any drawing threshold
# (tracker.thresholds.DRAW_CONFIDENCE): the eval (Task 4) needs low-confidence
# detections kept to draw its precision curve, and consumers apply their own bar.
MIN_CONFIDENCE = 0.05

BOX_COORDINATES = 4  # x0, y0, x1, y1

GPU_EXTRA_HINT = "install the gpu extra: uv pip install -e '.[gpu]'"


def weights_location(env_var: str, description: str) -> Path:
    """The local weights path named by `env_var`, or a loud error.

    Weights are baked into the server image at build time; a tracker never
    downloads them while serving a request, so a missing path is a broken image.
    """
    raw = os.environ.get(env_var)
    if not raw:
        raise FileNotFoundError(f"{env_var} is not set; point it at {description} (fetched at image build time)")
    path = Path(raw)
    if not path.exists():
        raise FileNotFoundError(f"{env_var}={path} does not exist; expected {description}")
    return path


def torch_device() -> str:
    """CUDA when present. CPU still works (smoke runs on a laptop) but is far too slow to serve, so say so."""
    import torch  # callers import it first, behind the gpu-extra check

    if torch.cuda.is_available():
        return "cuda"
    logger.warning("CUDA is not available; running the object tracker on CPU")
    return "cpu"


@runtime_checkable
class ObjectTracker(Protocol):
    name: str  # registry key, e.g. "sam3"

    def track(self, frames: Sequence[DecodedFrame], prompt: str) -> list[ObjectObservation | None]:
        """One entry per frame, in frame order. `prompt` names the object; a tracker may ignore it."""
        ...


@runtime_checkable
class PreloadableTracker(Protocol):
    """A tracker whose weights can be loaded before its first track call (OWLv2 today).

    Optional: track_clip loads it as its own progress stage, so a fresh container's
    import-and-load time shows separately in the job's stageSeconds.
    """

    def load(self) -> None: ...


@runtime_checkable
class MultiPromptTracker(Protocol):
    """A tracker that scores several prompts in one pass over the frames (OWLv2 today).

    Optional: track_clip uses it when a tracker has it, so two objects routed to the
    same model cost one pass instead of two.
    """

    def track_prompts(
        self, frames: Sequence[DecodedFrame], prompts: Sequence[str], on_frames_done: Callable[[int], None] | None = None
    ) -> list[list[ObjectObservation | None]]:
        """One track per prompt, in prompt order; `on_frames_done(n)` after each batch."""
        ...


def _clamp_unit(value: float) -> float:
    return min(max(value, 0.0), 1.0)


def _check_confidence(confidence: float) -> float:
    confidence = float(confidence)
    # A score outside [0, 1] means the model or its post-processing is broken;
    # clamping it would hide that.
    if not 0.0 <= confidence <= 1.0:
        raise ValueError(f"confidence must be in [0, 1], got {confidence}")
    return confidence


def observation_from_xyxy(
    x0: float, y0: float, x1: float, y1: float, confidence: float
) -> ObjectObservation | None:
    """Corners normalized to the display frame -> an observation clamped wholly inside it.

    None when the confidence is below the floor or nothing of the box is inside
    the image. Width is `x1 - x0` AFTER clamping both corners to [0, 1]; with
    x1 <= 1 the float sum x0 + (x1 - x0) cannot round above 1, so the contract's
    `x + w <= 1` holds without fudging.
    """
    confidence = _check_confidence(confidence)
    corners = [float(v) for v in (x0, y0, x1, y1)]
    if not all(math.isfinite(v) for v in corners):
        raise ValueError(f"box corners must be finite, got {corners}")
    x0, y0, x1, y1 = corners
    if x1 < x0 or y1 < y0:
        raise ValueError(f"inverted box: {corners}")
    if confidence < MIN_CONFIDENCE:
        return None
    x0, y0, x1, y1 = (_clamp_unit(v) for v in corners)
    width, height = x1 - x0, y1 - y0
    if width <= 0 or height <= 0:
        return None  # entirely outside the frame
    return ObjectObservation(
        box=(x0, y0, width, height),
        center=((x0 + x1) / 2, (y0 + y1) / 2),
        confidence=confidence,
    )


def best_box(boxes: np.ndarray, scores: np.ndarray, width: int, height: int) -> ObjectObservation | None:
    """The highest-scoring pixel-space xyxy box of one frame, normalized; None if there are none."""
    boxes, scores = np.asarray(boxes, dtype=np.float64), np.asarray(scores, dtype=np.float64)
    if scores.ndim != 1 or boxes.shape != (len(scores), BOX_COORDINATES):
        raise ValueError(f"expected boxes (N, 4) and scores (N,), got boxes {boxes.shape} and scores {scores.shape}")
    if len(scores) == 0:
        return None
    best = int(np.argmax(scores))
    x0, y0, x1, y1 = boxes[best]
    return observation_from_xyxy(x0 / width, y0 / height, x1 / width, y1 / height, scores[best])

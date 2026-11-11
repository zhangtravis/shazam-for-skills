"""TrackNet: a ball heatmap from three consecutive frames. Ignores the prompt.

Upstream: the TrackNetV4 project (github.com/TrackNetV4/TrackNetV4, MIT,
commit cb7eea7988474771ceac7e880bbffc35bfa87bca). Its tennis checkpoints are
Keras 3 `.keras` files, published in the maintainers' Google Drive folder
(linked from issue #4: drive.google.com/drive/folders/1x62y6EZa1ocLsJa069pMjjitOx8ctVge).

Weights: `new_tennis/best_model_base_new_data_e28.keras`, the TrackNetV2
baseline trained on their "new tennis" set, file named by TRACKNET_WEIGHTS; sha256
    d444dec83d61a4a08e24fa11831280a94df79955fac1b89c8f2842a26ac1dbf4
It uses only built-in Keras layers, so it loads with `keras.saving.load_model`
on the torch backend: no TensorFlow in the image. The motion-attention TrackNetV4
checkpoints in the same folder need custom layers (`MotionIncorporationLayerV1`,
`CombineOutputs`) whose code the repo never published, so they cannot load.

Input and output match upstream: frames resized to 512x288 with nearest-neighbour
(as their training loader, `keras.utils.load_img`, does), RGB, scaled to [0, 1],
three frames stacked channel-first into 9 planes; out come three sigmoid
heatmaps, one per input frame. Post-processing follows upstream `src/predict.py`:
threshold at 0.5, keep the external contour with the largest bounding box.
"""

import os
from collections.abc import Callable, Sequence

import cv2
import numpy as np
from PIL import Image

from tracker.contract import ObjectObservation
from tracker.objects.base import GPU_EXTRA_HINT, observation_from_xyxy, weights_location
from tracker.video import DecodedFrame

WEIGHTS_ENV = "TRACKNET_WEIGHTS"
INPUT_WIDTH, INPUT_HEIGHT = 512, 288
FRAMES_PER_INPUT = 3
PIXEL_SCALE = 255.0
HEATMAP_THRESHOLD = 0.5  # upstream src/predict.py
# Model inputs per forward pass. Activations dominate memory, not inputs: the
# U-Net keeps 64-128 channels at full 288x512 resolution. With the real
# checkpoint, 16 inputs ran out of memory at about 18 GB (Apple MPS); memory
# scales with the batch, so 4 needs roughly a quarter of that.
DEFAULT_BATCH_SIZE = 4

# (N, 9, 288, 512) float32 in [0, 1] -> (N, 3, 288, 512) heatmaps in [0, 1].
PredictFn = Callable[[np.ndarray], np.ndarray]


def input_windows(count: int) -> list[tuple[int, ...]]:
    """Frame indices for each 3-frame model input, together covering every frame.

    Non-overlapping triples as upstream runs them. A short tail reuses the last
    full triple ending at the final frame (or repeats the last frame when the
    clip is shorter than three), so every frame gets a heatmap without inventing
    frames between real ones.
    """
    windows = []
    for start in range(0, count, FRAMES_PER_INPUT):
        if start + FRAMES_PER_INPUT <= count:
            windows.append(tuple(range(start, start + FRAMES_PER_INPUT)))
        else:
            first = max(count - FRAMES_PER_INPUT, 0)
            windows.append(tuple(min(i, count - 1) for i in range(first, first + FRAMES_PER_INPUT)))
    return windows


def _model_input(trio: Sequence[np.ndarray]) -> np.ndarray:
    planes = []
    for rgb in trio:
        resized = Image.fromarray(rgb).resize((INPUT_WIDTH, INPUT_HEIGHT), Image.Resampling.NEAREST)
        planes.append(np.moveaxis(np.asarray(resized, dtype=np.float32), -1, 0))
    return np.concatenate(planes, axis=0) / PIXEL_SCALE


def heatmap_to_observation(heatmap: np.ndarray) -> ObjectObservation | None:
    """Upstream post-processing: the largest blob above the threshold, as a box.

    Confidence is the heatmap's peak inside that box, so it is always above the
    0.5 threshold: TrackNet never reports a weaker ball than that.
    """
    binary = (heatmap > HEATMAP_THRESHOLD).astype(np.uint8)
    if not binary.any():
        return None
    contours, _ = cv2.findContours(binary, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    x, y, w, h = max((cv2.boundingRect(c) for c in contours), key=lambda r: r[2] * r[3])
    peak = float(heatmap[y : y + h, x : x + w].max())
    # Heatmap pixels span the whole display frame (the resize ignores aspect ratio).
    return observation_from_xyxy(
        x / INPUT_WIDTH, y / INPUT_HEIGHT, (x + w) / INPUT_WIDTH, (y + h) / INPUT_HEIGHT, peak
    )


class TrackNetTracker:
    name = "tracknet"

    def __init__(self, predict: PredictFn | None = None, batch_size: int = DEFAULT_BATCH_SIZE):
        self._predict = predict  # None until first use: the model loads lazily, once
        self._batch_size = batch_size

    def track(self, frames: Sequence[DecodedFrame], prompt: str) -> list[ObjectObservation | None]:
        if not frames:
            return []
        predict = self._predict or self._load()
        windows = input_windows(len(frames))
        track: list[ObjectObservation | None] = [None] * len(frames)
        assigned = [False] * len(frames)
        for start in range(0, len(windows), self._batch_size):
            chunk = windows[start : start + self._batch_size]
            batch = np.stack([_model_input([frames[i].rgb for i in window]) for window in chunk])
            heatmaps = np.asarray(predict(batch))
            expected = (len(chunk), FRAMES_PER_INPUT, INPUT_HEIGHT, INPUT_WIDTH)
            if heatmaps.shape != expected:
                raise ValueError(f"TrackNet returned heatmaps of shape {heatmaps.shape}, expected {expected}")
            for window, window_heatmaps in zip(chunk, heatmaps, strict=True):
                for frame_idx, heatmap in zip(window, window_heatmaps, strict=True):
                    # A frame repeated by a tail window keeps its first (own-position) heatmap.
                    if not assigned[frame_idx]:
                        track[frame_idx] = heatmap_to_observation(heatmap)
                        assigned[frame_idx] = True
        return track

    def _load(self) -> PredictFn:
        weights = weights_location(WEIGHTS_ENV, "the TrackNetV4 project's best_model_base_new_data_e28.keras")
        # Keras reads its backend once, at import. torch is the only one we ship;
        # an explicit KERAS_BACKEND from the environment still wins.
        os.environ.setdefault("KERAS_BACKEND", "torch")
        try:
            import keras
        except ImportError as err:
            raise ImportError(f"TrackNet needs keras and torch; {GPU_EXTRA_HINT}") from err
        # compile=False: the checkpoint's training loss is a custom function we do not need.
        # safe_mode stays on: refuse to deserialize arbitrary code from the file.
        model = keras.saving.load_model(weights, compile=False, safe_mode=True)

        def predict(batch: np.ndarray) -> np.ndarray:
            return np.asarray(model.predict(batch, batch_size=len(batch), verbose=0))

        self._predict = predict
        return predict

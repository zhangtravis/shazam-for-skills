"""OWLv2: per-frame open-vocabulary detection, highest-scoring box per frame.

Apache 2.0 code and weights, which is why it is the provisional default while
SAM 3's licence is unconfirmed (see tracker.objects.TRACKER_FOR_KIND).

Upstream: Hugging Face `transformers` (`Owlv2Processor`, `Owlv2ForObjectDetection`,
`post_process_grounded_object_detection`), checked against transformers 5.22.2.
Weights: a local snapshot of `google/owlv2-base-patch16-ensemble` (revision
cfd3195ba4ea9592eec887ded089f4c08eff231d: config, tokenizer and preprocessor
JSON/TXT files plus `model.safetensors`), directory named by OWLV2_CHECKPOINT.
"""

from collections.abc import Callable, Sequence

import numpy as np

from tracker.contract import ObjectObservation
from tracker.objects.base import GPU_EXTRA_HINT, MIN_CONFIDENCE, best_box, torch_device, weights_location
from tracker.video import DecodedFrame

CHECKPOINT_ENV = "OWLV2_CHECKPOINT"
# Frames per forward pass. Each is padded to a 960x960 square inside the
# processor, so 8 keeps a batch around a few GB on a 24 GB L4.
DEFAULT_BATCH_SIZE = 8

Detections = tuple[np.ndarray, np.ndarray]  # boxes (N, 4) pixel xyxy, scores (N,)
# images (H x W x 3 uint8 RGB) and the prompt -> one Detections per image, same order.
DetectFn = Callable[[Sequence[np.ndarray], str], list[Detections]]


class Owlv2Tracker:
    name = "owlv2"

    def __init__(self, detect: DetectFn | None = None, batch_size: int = DEFAULT_BATCH_SIZE):
        self._detect = detect  # None until first use: the model loads lazily, once
        self._batch_size = batch_size

    def track(self, frames: Sequence[DecodedFrame], prompt: str) -> list[ObjectObservation | None]:
        if not frames:
            return []
        detect = self._detect or self._load()
        track: list[ObjectObservation | None] = []
        for start in range(0, len(frames), self._batch_size):
            batch = frames[start : start + self._batch_size]
            detections = detect([frame.rgb for frame in batch], prompt)
            if len(detections) != len(batch):
                raise RuntimeError(f"OWLv2 returned {len(detections)} detections for {len(batch)} frames")
            for frame, (boxes, scores) in zip(batch, detections, strict=True):
                height, width = frame.rgb.shape[:2]
                track.append(best_box(boxes, scores, width, height))
        return track

    def _load(self) -> DetectFn:
        checkpoint = weights_location(CHECKPOINT_ENV, "a local google/owlv2-base-patch16-ensemble snapshot")
        try:
            import torch
            from transformers import Owlv2ForObjectDetection, Owlv2Processor
        except ImportError as err:
            raise ImportError(f"OWLv2 needs torch and transformers; {GPU_EXTRA_HINT}") from err
        device = torch_device()
        # local_files_only: never reach for the network at request time.
        processor = Owlv2Processor.from_pretrained(checkpoint, local_files_only=True)
        model = Owlv2ForObjectDetection.from_pretrained(checkpoint, local_files_only=True).to(device).eval()

        def detect(images: Sequence[np.ndarray], prompt: str) -> list[Detections]:
            inputs = processor(text=[[prompt]] * len(images), images=list(images), return_tensors="pt").to(device)
            with torch.inference_mode():
                outputs = model(**inputs)
            # target_sizes are (height, width) of the ORIGINAL frames, not the padded
            # square. Checked in transformers 5.22.2, models/owlv2/image_processing_owlv2.py:
            # `_pad_images` (l.266-277) pads only bottom and right, to max(h, w), and
            # `post_process_object_detection` (l.136; scaling call l.177) multiplies the
            # padded-square-relative boxes by `max_size = torch.max(h, w)` in `_scale_boxes`
            # (l.78-106, max at l.101). Top-left origin plus that scale gives original-frame
            # pixels. tests/test_objects.py checks it on real frames (racket box vs wrist).
            results = processor.post_process_grounded_object_detection(
                outputs=outputs,
                threshold=MIN_CONFIDENCE,
                target_sizes=[image.shape[:2] for image in images],
            )
            return [(r["boxes"].float().cpu().numpy(), r["scores"].float().cpu().numpy()) for r in results]

        self._detect = detect
        return detect

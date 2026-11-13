"""OWLv2: per-frame open-vocabulary detection, highest-scoring box per frame per prompt.

Apache 2.0 code and weights, which is why it is the provisional default while
SAM 3's licence is unconfirmed (see tracker.objects.TRACKER_FOR_KIND).

Upstream: Hugging Face `transformers` (`Owlv2Processor`, `Owlv2ForObjectDetection`,
`post_process_grounded_object_detection`), checked against transformers 5.22.2.
Weights: a local snapshot of `google/owlv2-base-patch16-ensemble` (revision
cfd3195ba4ea9592eec887ded089f4c08eff231d: config, tokenizer and preprocessor
JSON/TXT files plus `model.safetensors`), directory named by OWLV2_CHECKPOINT.

Speed (measured 2026-11-12 on the production A10, 1080x1920 frames, batches of 8):
- Preprocessing ran on the CPU at 433 ms a frame: the processor pads each frame to a
  square, Gaussian-blurs it and resizes it in float32. On the GPU it is 5 ms, and the
  pixel values agree to 1.4e-6, so it moved there.
- The forward pass is 146 ms a frame in float32 and 27 ms under float16 autocast.
- Every prompt is scored in ONE forward pass: the image encoder (nearly all the cost)
  runs once, and each prompt's logits match a single-prompt pass to 1e-5, because a
  query's class logits depend only on that query's text embedding.
"""

from collections.abc import Callable, Sequence

import numpy as np

from tracker.contract import ObjectObservation
from tracker.objects.base import GPU_EXTRA_HINT, MIN_CONFIDENCE, best_box, torch_device, weights_location
from tracker.video import DecodedFrame

CHECKPOINT_ENV = "OWLV2_CHECKPOINT"
# Frames per forward pass. Each is padded to a 960x960 square inside the
# processor, so 8 keeps a batch around a few GB on a 24 GB A10.
DEFAULT_BATCH_SIZE = 8

Detections = tuple[np.ndarray, np.ndarray]  # boxes (N, 4) pixel xyxy, scores (N,)
# images (H x W x 3 uint8 RGB) and the prompts -> for each image, one Detections per
# prompt, both in the order given.
DetectFn = Callable[[Sequence[np.ndarray], Sequence[str]], list[list[Detections]]]
# Frames finished so far, called after each batch.
FramesDoneFn = Callable[[int], None]


class Owlv2Tracker:
    name = "owlv2"

    def __init__(self, detect: DetectFn | None = None, batch_size: int = DEFAULT_BATCH_SIZE):
        self._detect = detect  # None until first use: the model loads lazily, once
        self._batch_size = batch_size

    def load(self) -> None:
        """Load the weights now rather than on the first track call."""
        if self._detect is None:
            self._load()

    def track(self, frames: Sequence[DecodedFrame], prompt: str) -> list[ObjectObservation | None]:
        return self.track_prompts(frames, [prompt])[0]

    def track_prompts(
        self, frames: Sequence[DecodedFrame], prompts: Sequence[str], on_frames_done: FramesDoneFn | None = None
    ) -> list[list[ObjectObservation | None]]:
        """One track per prompt (in prompt order), each with one entry per frame."""
        if not prompts:
            raise ValueError("track_prompts needs at least one prompt")
        tracks: list[list[ObjectObservation | None]] = [[] for _ in prompts]
        if not frames:
            return tracks
        detect = self._detect or self._load()
        for start in range(0, len(frames), self._batch_size):
            batch = frames[start : start + self._batch_size]
            detections = detect([frame.rgb for frame in batch], list(prompts))
            if len(detections) != len(batch):
                raise RuntimeError(f"OWLv2 returned detections for {len(detections)} images, not {len(batch)}")
            for frame, per_prompt in zip(batch, detections, strict=True):
                if len(per_prompt) != len(prompts):
                    raise RuntimeError(f"OWLv2 returned {len(per_prompt)} detections for {len(prompts)} prompts")
                height, width = frame.rgb.shape[:2]
                for track, (boxes, scores) in zip(tracks, per_prompt, strict=True):
                    track.append(best_box(boxes, scores, width, height))
            if on_frames_done is not None:
                on_frames_done(start + len(batch))
        return tracks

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
        # float16 autocast on the GPU only; a CPU smoke run keeps float32.
        half_precision = device == "cuda"

        def detect(images: Sequence[np.ndarray], prompts: Sequence[str]) -> list[list[Detections]]:
            # device=: the processor's pad/blur/resize runs where the model does.
            inputs = processor(
                text=[list(prompts)] * len(images), images=list(images), return_tensors="pt", device=device
            ).to(device)
            with torch.inference_mode(), torch.autocast(device, dtype=torch.float16, enabled=half_precision):
                outputs = model(**inputs)
            return split_by_prompt(
                outputs.logits.float(),
                outputs.pred_boxes.float(),
                [image.shape[:2] for image in images],
                lambda logits, boxes, sizes: processor.post_process_grounded_object_detection(
                    outputs=_Outputs(logits=logits, pred_boxes=boxes), threshold=MIN_CONFIDENCE, target_sizes=sizes
                ),
            )

        self._detect = detect
        return detect


class _Outputs:
    """The two fields post-processing reads (transformers 5.22.2,
    models/owlv2/image_processing_owlv2.py `post_process_object_detection`: `outputs.logits`
    and `outputs.pred_boxes`, nothing else)."""

    def __init__(self, logits, pred_boxes):
        self.logits = logits
        self.pred_boxes = pred_boxes


# (logits for ONE prompt (B, P, 1), pred_boxes (B, P, 4), target sizes) -> one result dict
# per image with "boxes" and "scores" tensors.
PostProcessFn = Callable[[object, object, list[tuple[int, int]]], list[dict]]


def split_by_prompt(logits, pred_boxes, target_sizes: list[tuple[int, int]], post_process: PostProcessFn) -> list[list[Detections]]:
    """Per image, one Detections per prompt, from one multi-prompt forward pass.

    Post-processing is run once per prompt on that prompt's logits alone. Run on all
    prompts at once it would take each box's best-scoring prompt (`max` over the last
    axis) and drop the box from every other prompt, so a box that is "racket" at 0.6
    and "ball" at 0.4 would vanish from the ball track. Separately, each prompt sees
    exactly what a single-prompt pass would.

    target_sizes are (height, width) of the ORIGINAL frames, not the padded square.
    Checked in transformers 5.22.2, models/owlv2/image_processing_owlv2.py:
    `_pad_images` pads only bottom and right, to max(h, w), and
    `post_process_object_detection` multiplies the padded-square-relative boxes by
    `max_size = torch.max(h, w)` in `_scale_boxes`. Top-left origin plus that scale
    gives original-frame pixels. tests/test_objects.py checks it on real frames.
    """
    prompt_count = logits.shape[-1]
    per_prompt = [
        post_process(logits[..., q : q + 1], pred_boxes, target_sizes) for q in range(prompt_count)
    ]
    return [
        [(result["boxes"].cpu().numpy(), result["scores"].cpu().numpy()) for result in (per_prompt[q][i] for q in range(prompt_count))]
        for i in range(len(target_sizes))
    ]

"""SAM 3: text prompt -> segment and track the concept through the whole clip.

The text prompt belongs to the session, not to one frame: SAM 3's detector runs
on every frame during propagation, so the object is picked up on the first
frame where the concept appears and its tracker carries it from there. We
propagate forward from frame 0 and keep the highest-scoring object per frame.

LICENCE: SAM 3's weights are under Meta's custom "SAM License". The spec forbids
depending on it until commercial use is confirmed, so this adapter is a
candidate for Task 5 to measure, not a default (see TRACKER_FOR_KIND).

Upstream: Hugging Face `transformers` (`Sam3VideoModel`, `Sam3VideoProcessor`:
`init_video_session`, `add_text_prompt`, `propagate_in_video_iterator`,
`postprocess_outputs`), checked against transformers 5.22.2. We use it rather
than Meta's `sam3` package because that one hard-codes `.cuda()`, imports
`triton` and the undeclared `psutil`, caps numpy below 2.4, and its 0.1.4 wheel
ships without the BPE vocabulary its default path points at.
Weights: a local snapshot of the gated `facebook/sam3` repo (revision
3c879f39826c281e95690f02c7821c4de09afae7: `config.json`, `model.safetensors`,
`processor_config.json` and the tokenizer files), directory named by SAM3_CHECKPOINT.
"""

from collections.abc import Callable, Iterable, Sequence

import numpy as np

from tracker.contract import ObjectObservation
from tracker.objects.base import GPU_EXTRA_HINT, best_box, torch_device, weights_location
from tracker.video import DecodedFrame

CHECKPOINT_ENV = "SAM3_CHECKPOINT"

# (frame index, scores (N,), boxes (N, 4) pixel xyxy) for each frame, in any order.
FrameObjects = tuple[int, np.ndarray, np.ndarray]
# video (T x H x W x 3 uint8 RGB) and the prompt -> objects for every frame.
SegmentFn = Callable[[np.ndarray, str], Iterable[FrameObjects]]


class Sam3Tracker:
    name = "sam3"

    def __init__(self, segment: SegmentFn | None = None):
        self._segment = segment  # None until first use: the model loads lazily, once

    def track(self, frames: Sequence[DecodedFrame], prompt: str) -> list[ObjectObservation | None]:
        if not frames:
            return []
        segment = self._segment or self._load()
        video = np.stack([frame.rgb for frame in frames])
        height, width = video.shape[1:3]
        track: list[ObjectObservation | None] = [None] * len(frames)
        seen = [False] * len(frames)
        for frame_idx, scores, boxes in segment(video, prompt):
            if not 0 <= frame_idx < len(frames):
                raise RuntimeError(f"SAM 3 returned frame {frame_idx}, out of range for {len(frames)} frames")
            track[frame_idx] = best_box(boxes, scores, width, height)
            seen[frame_idx] = True
        # A frame propagation never reached would otherwise read as "not seen".
        missing = [i for i, done in enumerate(seen) if not done]
        if missing:
            raise RuntimeError(f"SAM 3 propagation produced no output for frame {missing[0]} ({len(missing)} missing)")
        return track

    def _load(self) -> SegmentFn:
        checkpoint = weights_location(CHECKPOINT_ENV, "a local facebook/sam3 snapshot")
        try:
            import torch
            from transformers import Sam3VideoModel, Sam3VideoProcessor
        except ImportError as err:
            raise ImportError(f"SAM 3 needs torch and transformers; {GPU_EXTRA_HINT}") from err
        device = torch_device()
        # local_files_only: never reach for the network at request time.
        processor = Sam3VideoProcessor.from_pretrained(checkpoint, local_files_only=True)
        model = Sam3VideoModel.from_pretrained(checkpoint, local_files_only=True).to(device).eval()

        def segment(video: np.ndarray, prompt: str) -> Iterable[FrameObjects]:
            # Decoded frames stay in host memory; only the frame being processed moves
            # to the GPU, so clip length does not bound GPU memory. Host memory is the
            # cost: about 12 MB per frame once resized to 1008x1008 float32.
            session = processor.init_video_session(
                video=video,
                inference_device=device,
                processing_device="cpu",
                video_storage_device="cpu",
            )
            session = processor.add_text_prompt(inference_session=session, text=prompt)
            with torch.inference_mode():
                for outputs in model.propagate_in_video_iterator(inference_session=session, start_frame_idx=0):
                    post = processor.postprocess_outputs(session, outputs)
                    yield (
                        outputs.frame_idx,
                        post["scores"].float().cpu().numpy(),
                        post["boxes"].float().cpu().numpy(),
                    )

        self._segment = segment
        return segment

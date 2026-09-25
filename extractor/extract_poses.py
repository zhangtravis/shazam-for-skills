"""MediaPipe pose extraction: video in, landmarks out.

DEPRECATED for production as of docs/decisions/0015-on-device-ios-extraction.md -
kept for Travis / comparison experiments, not the production path. See that
ADR and extractor/README.md's own updated header for why: both extraction
jobs now run on-device via the official MediaPipe iOS SDK instead.

The one Python service in an otherwise-TypeScript repo, per
`docs/decisions/0002-python-only-for-the-extractor.md`. It replaces the
headless-Chromium harness in `scripts/extract.html`, and serves both
extraction jobs - reference clips and user attempts - from one code path
(issue #38, `docs/ARCHITECTURE.md` "One extraction runtime").

Output shape is deliberately identical to `extract.html`'s
`window.extractLandmarks`, so `pipeline/`'s `FrameLandmarks[]` consumers and
the TypeScript mapping around them need no change.
"""

import argparse
import json
import math
import sys
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import cv2
import mediapipe as mp
from mediapipe.tasks import python as mp_python
from mediapipe.tasks.python import vision

REPO_ROOT = Path(__file__).resolve().parent.parent

# Shared with scripts/extract.html, which loads the same file over HTTP. One
# copy on disk means the two extractors cannot drift onto different weights
# while #12 is still in progress. Gitignored (9MB) - `npm run fetch-model`.
DEFAULT_MODEL_PATH = REPO_ROOT / "scripts" / "models" / "pose_landmarker_full.task"


@dataclass(frozen=True)
class VideoInfo:
    width: int
    height: int
    fps: float
    frame_count: int


def frame_timestamp_ms(frame_idx: int, fps: float) -> int:
    """The timestamp `extract.html` would have seeked to for this frame.

    `math.floor(x + 0.5)` rather than `round(x)` on purpose: Python's `round`
    is half-to-even, JavaScript's `Math.round` is half-up, and they disagree
    whenever `frame_idx / fps * 1000` lands exactly on .5. Every extractor
    must agree on which instant a frame index names, or the two produce
    landmarks for different moments and every downstream comparison is
    measuring the wrong thing.
    """
    return math.floor(frame_idx / fps * 1000 + 0.5)


def probe_video(path: Path) -> VideoInfo:
    capture = cv2.VideoCapture(str(path))
    if not capture.isOpened():
        raise FileNotFoundError(f"cannot open video: {path}")
    try:
        return VideoInfo(
            width=int(capture.get(cv2.CAP_PROP_FRAME_WIDTH)),
            height=int(capture.get(cv2.CAP_PROP_FRAME_HEIGHT)),
            fps=capture.get(cv2.CAP_PROP_FPS),
            frame_count=int(capture.get(cv2.CAP_PROP_FRAME_COUNT)),
        )
    finally:
        capture.release()


def _create_landmarker(model_path: Path, num_poses: int = 1) -> vision.PoseLandmarker:
    if not Path(model_path).exists():
        raise FileNotFoundError(
            f"pose model not found at {model_path} - run `npm run fetch-model`"
        )
    options = vision.PoseLandmarkerOptions(
        base_options=mp_python.BaseOptions(model_asset_path=str(model_path)),
        running_mode=vision.RunningMode.VIDEO,
        # Defaults to 1, which is every existing caller's behaviour. Raise it
        # when the footage has more than one body in frame: MediaPipe returns
        # ONE pose by default and nothing says which person it picked, so a
        # clip of a hitter with a setter standing at the net can silently be
        # an extraction of the setter (measured on JZMumTtAe5s and
        # CSIhUzuAVAM, 2026-09-06 - both track a stationary bystander and
        # never register the jump). Emitting every pose lets a caller choose,
        # which scripts/selectMovingSubject.ts does by motion.
        num_poses=num_poses,
    )
    return vision.PoseLandmarker.create_from_options(options)


def _serialize_frame(frame_idx: int, timestamp_ms: int, detection: Any) -> dict:
    """Matches extract.html exactly: an undetected frame carries no landmark
    keys at all, rather than nulls or empty lists.

    `image`/`world` always describe MediaPipe's FIRST pose, so every existing
    consumer is unchanged. When the landmarker was built for more than one
    pose and more than one was found, the extras are additionally carried in
    `poses`, which only a caller that asked for them looks at. MediaPipe
    assigns no identity to these and their order is not stable across frames -
    linking them into per-person tracks is the reader's job
    (scripts/subjectTracking.ts).
    """
    entry: dict[str, Any] = {
        "frameIdx": frame_idx,
        "timestampMs": timestamp_ms,
        "detected": False,
    }
    if not detection.pose_landmarks:
        return entry
    entry["detected"] = True
    # Image landmarks carry visibility; world landmarks do not - the browser
    # harness drops it there too, and pipeline/'s WorldLandmark is a 3-tuple.
    entry["image"] = [
        [lm.x, lm.y, lm.z, lm.visibility] for lm in detection.pose_landmarks[0]
    ]
    entry["world"] = [
        [lm.x, lm.y, lm.z] for lm in detection.pose_world_landmarks[0]
    ]
    if len(detection.pose_landmarks) > 1:
        entry["poses"] = [
            {
                "image": [[lm.x, lm.y, lm.z, lm.visibility] for lm in pose],
                "world": [[lm.x, lm.y, lm.z] for lm in world],
            }
            for pose, world in zip(detection.pose_landmarks, detection.pose_world_landmarks)
        ]
    return entry


def extract_landmarks(
    video_path: Path,
    model_path: Path = DEFAULT_MODEL_PATH,
    fps: float | None = None,
    num_poses: int = 1,
) -> dict:
    """Decode every frame once, run pose on it, emit extract.html's JSON shape.

    One sequential decode pass, no seeking - `docs/decisions/0002` names the
    single decode as the reason this job is Python at all. The browser harness
    seeks per frame because a `<video>` element gives it no other option; that
    is its slowest property, not a behaviour worth reproducing.
    """
    info = probe_video(video_path)
    resolved_fps = fps if fps else info.fps

    capture = cv2.VideoCapture(str(video_path))
    if not capture.isOpened():
        raise FileNotFoundError(f"cannot open video: {video_path}")

    results = []
    try:
        landmarker = _create_landmarker(model_path, num_poses)
        try:
            frame_idx = 0
            while True:
                ok, bgr_frame = capture.read()
                if not ok:
                    break
                timestamp_ms = frame_timestamp_ms(frame_idx, resolved_fps)
                rgb_frame = cv2.cvtColor(bgr_frame, cv2.COLOR_BGR2RGB)
                image = mp.Image(image_format=mp.ImageFormat.SRGB, data=rgb_frame)
                detection = landmarker.detect_for_video(image, timestamp_ms)
                results.append(_serialize_frame(frame_idx, timestamp_ms, detection))
                frame_idx += 1
        finally:
            landmarker.close()
    finally:
        capture.release()

    return {
        "width": info.width,
        "height": info.height,
        "fps": resolved_fps,
        # The count actually decoded, not CAP_PROP_FRAME_COUNT's estimate -
        # that property is derived from container metadata and is wrong on
        # some encoders. Trusting it would make `results` shorter than
        # `frameCount` and silently misalign every phase index downstream.
        "frameCount": len(results),
        "results": results,
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="Extract MediaPipe pose landmarks from a video as JSON."
    )
    parser.add_argument("video", help="path to the .mp4/.mov to extract")
    parser.add_argument(
        "--model",
        default=str(DEFAULT_MODEL_PATH),
        help=f"pose landmarker .task file (default: {DEFAULT_MODEL_PATH})",
    )
    parser.add_argument(
        "--fps",
        type=float,
        default=None,
        help="override the container's declared frame rate",
    )
    parser.add_argument(
        "--num-poses",
        type=int,
        default=1,
        help=(
            "how many people to detect per frame (default 1). Above 1, every "
            "pose is carried in each frame's `poses` list; pick one with "
            "scripts/selectMovingSubject.ts"
        ),
    )
    parser.add_argument(
        "--out",
        default=None,
        help="write JSON here and print the path; default is JSON on stdout",
    )
    args = parser.parse_args(argv)

    try:
        result = extract_landmarks(Path(args.video), Path(args.model), args.fps, args.num_poses)
    except FileNotFoundError as err:
        # A clean message, not a traceback: the usual causes are a missing
        # model or a mistyped path, and both have an obvious fix the caller
        # should be told rather than made to infer from a stack.
        print(f"error: {err}", file=sys.stderr)
        return 1

    detected = sum(1 for entry in result["results"] if entry["detected"])
    print(
        f"{detected}/{result['frameCount']} frames detected "
        f"({result['width']}x{result['height']} @ {result['fps']:.3f}fps)",
        file=sys.stderr,
    )

    if args.out:
        Path(args.out).write_text(json.dumps(result))
        print(args.out)
    else:
        json.dump(result, sys.stdout)
    return 0


if __name__ == "__main__":
    sys.exit(main())

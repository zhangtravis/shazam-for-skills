"""CLI: `python -m tracker.cli track <video> --out <tracks.json.gz>`."""

import argparse
import gzip
import sys
from pathlib import Path

from tracker import TRACKER_VERSION
from tracker.body_mediapipe import track_body
from tracker.contract import ClipTracks, VideoMeta
from tracker.video import probe

DEFAULT_MODEL_PATH = Path(__file__).resolve().parents[2] / "models" / "pose_landmarker_full.task"


def build_tracks(video: Path, model_path: Path) -> ClipTracks:
    meta = probe(video)
    body = track_body(video, model_path)
    return ClipTracks.model_validate(
        {
            "formatVersion": 1,
            "trackerVersion": TRACKER_VERSION,
            "video": VideoMeta(
                width=meta.width,
                height=meta.height,
                fps=meta.fps,
                # Decoded count is the truth the body list must match exactly.
                frame_count=len(body),
                duration_ms=meta.duration_ms,
            ).model_dump(by_alias=True),
            "body": body,
            "objects": {},
        }
    )


def parse_object_specs(specs: list[str]) -> dict[str, str]:
    parsed: dict[str, str] = {}
    for spec in specs:
        name, sep, prompt = spec.partition("=")
        if not sep or not name or not prompt:
            raise ValueError(f"--object expects name=prompt, got {spec!r}")
        parsed[name] = prompt
    return parsed


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="tracker")
    sub = parser.add_subparsers(dest="command", required=True)
    track = sub.add_parser("track", help="track a video into ClipTracks JSON (gzip)")
    track.add_argument("video", type=Path)
    track.add_argument("--out", type=Path, required=True, help="output path, e.g. tracks.json.gz")
    track.add_argument("--model", type=Path, default=DEFAULT_MODEL_PATH)
    track.add_argument("--object", action="append", default=[], metavar="NAME=PROMPT")
    args = parser.parse_args(argv)

    try:
        objects = parse_object_specs(args.object)
        if objects:
            # Object trackers land in a later task; refuse rather than silently emit no objects.
            raise NotImplementedError("object tracking is not implemented yet")
        tracks = build_tracks(args.video, args.model)
    except (FileNotFoundError, ValueError, NotImplementedError) as err:
        print(f"error: {err}", file=sys.stderr)
        return 1

    args.out.write_bytes(gzip.compress(tracks.model_dump_json(by_alias=True).encode()))
    detected = sum(1 for f in tracks.body if f.detected)
    print(f"{detected}/{len(tracks.body)} frames detected -> {args.out}", file=sys.stderr)
    return 0


if __name__ == "__main__":
    sys.exit(main())

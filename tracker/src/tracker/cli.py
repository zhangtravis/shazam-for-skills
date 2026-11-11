"""CLI: `python -m tracker.cli track <video> --out <tracks.json.gz> [--object name=prompt ...]`."""

import argparse
import gzip
import sys
from pathlib import Path

from pydantic import ValidationError

from tracker.track_clip import POSE_MODEL_ENV, ObjectSpec, TrackingError, check_unique_names, track_clip


def parse_object_specs(specs: list[str]) -> list[ObjectSpec]:
    parsed: list[ObjectSpec] = []
    for spec in specs:
        name, sep, prompt = spec.partition("=")
        if not sep or not name or not prompt:
            raise ValueError(f"--object expects name=prompt, got {spec!r}")
        try:
            parsed.append(ObjectSpec(name=name, prompt=prompt))
        except ValidationError as err:
            raise ValueError(f"--object {spec!r}: the name must be an identifier like 'ball'") from err
    check_unique_names(parsed)
    return parsed


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="tracker")
    sub = parser.add_subparsers(dest="command", required=True)
    track = sub.add_parser("track", help="track a video into ClipTracks JSON (gzip)")
    track.add_argument("video", type=Path)
    track.add_argument("--out", type=Path, required=True, help="output path, e.g. tracks.json.gz")
    track.add_argument(
        "--model",
        type=Path,
        default=None,
        help=f"pose model (default: ${POSE_MODEL_ENV}, else tracker/models/pose_landmarker_full.task)",
    )
    track.add_argument("--object", action="append", default=[], metavar="NAME=PROMPT")
    args = parser.parse_args(argv)

    try:
        objects = parse_object_specs(args.object)
        tracks = track_clip(args.video, objects, pose_model=args.model)
    except TrackingError as err:
        # The short reason, then what caused it: an operator at a terminal needs both.
        print(f"error: {err} ({err.__cause__})", file=sys.stderr)
        return 1
    except (FileNotFoundError, ValueError) as err:
        print(f"error: {err}", file=sys.stderr)
        return 1

    args.out.write_bytes(gzip.compress(tracks.model_dump_json(by_alias=True).encode()))
    detected = sum(1 for f in tracks.body if f.detected)
    seen = ", ".join(f"{name} {sum(o is not None for o in track)}" for name, track in tracks.objects.items())
    print(f"{detected}/{len(tracks.body)} frames detected{f' ({seen})' if seen else ''} -> {args.out}", file=sys.stderr)
    return 0


if __name__ == "__main__":
    sys.exit(main())

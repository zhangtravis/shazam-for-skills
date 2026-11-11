"""Print small grayscale versions of frames idx-1, idx, idx+1 as JSON (for check-seek.mjs).

    uv run --project tracker python devtools/label-frames/decode_frames.py <video> <idx,idx,...>

Uses tracker.video.frames(), the decoder the tracks come from, so the browser is
compared against exactly the frame a label will be scored against.
"""

import json
import sys
from pathlib import Path

from PIL import Image

from tracker.video import frames

THUMB = 48  # both sides are resized to THUMB x THUMB, grayscale, before comparing


def thumb(rgb) -> list[int]:
    gray = Image.fromarray(rgb).convert("L").resize((THUMB, THUMB), Image.Resampling.BOX)
    return list(gray.tobytes())


def main(video: Path, indices: list[int]) -> None:
    wanted = {j for i in indices for j in (i - 1, i, i + 1)}
    out = {}
    for frame in frames(video):
        if frame.index in wanted:
            out[str(frame.index)] = thumb(frame.rgb)
        if frame.index > max(wanted):
            break
    json.dump(out, sys.stdout)


if __name__ == "__main__":
    main(Path(sys.argv[1]), [int(x) for x in sys.argv[2].split(",")])

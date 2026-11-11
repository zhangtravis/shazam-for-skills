"""Tracking accuracy against points a person clicked (feeds ADR 0023 / Task 5).

Two commands:

    python -m tracker.eval frame-list <clip>... --root <repo> --out frame-list.json
    python -m tracker.eval <tracks-dir> <labels-dir>

Labels live in normalized display coordinates (the same frame as the tracks).
Each labelled clip also has one calibration record, clicked once in the tool:
`ballRadius`, a fraction of the clip's LONG EDGE (so it converts to pixels with
one multiply, whatever the aspect ratio). Torso length comes from the tracked
body at the labelled frame instead.

Tolerances (pixels):

* ball: max(1.5 x radius, 6 px on a 1920 px long edge scaled to this clip).
  A visible ball label with no `ballRadius` is skipped ("unscorable"), with a warning.
* racket (ruling R10): labelled per frame with two clicks, `racketButt` and
  `racketTip`. Scored by the distance from the tracker's box CENTRE to the
  midpoint of butt and tip, within 15% of that frame's butt-to-tip length
  (pixels, width and height converted separately). A frame missing either click
  (or marking it "not visible") is "unscorable" for the racket.
* wrist / elbow: 4% of torso length (shoulder midpoint to hip midpoint)

The labelled wrist/elbow is the racket-holding hand's. Handedness is unreliable
on these clips, so each label is scored against whichever tracked side (left or
right) is nearer, and that side is reported.

Precision at a threshold t: among labelled frames where the tracker reported a
confidence >= t, the share that was within tolerance of a visible label. A
detection where the person marked "not visible" is a false detection. Task 5
picks each DRAW_CONFIDENCE as the lowest `threshold` whose `precision` >= 0.95
(`lowest_threshold_at_precision`).
"""

import argparse
import gzip
import json
import logging
import math
import sys
from dataclasses import dataclass, field
from pathlib import Path

from pydantic import BaseModel, ConfigDict, field_validator
from pydantic.alias_generators import to_camel

from tracker.contract import ClipTracks
from tracker.video import frames as decode_frames

LABEL_KINDS = ("ball", "racketButt", "racketTip", "wrist", "elbow")
REPORT_KINDS = ("ball", "racket", "wrist", "elbow")
# MediaPipe 33-point order.
LEFT_SHOULDER, RIGHT_SHOULDER = 11, 12
LEFT_HIP, RIGHT_HIP = 23, 24
BODY_LANDMARKS = {"wrist": {"left": 15, "right": 16}, "elbow": {"left": 13, "right": 14}}
VISIBILITY_INDEX = 3

BALL_RADIUS_TOLERANCE_FACTOR = 1.5
BALL_FLOOR_PX = 6.0
BALL_FLOOR_REFERENCE_LONG_EDGE_PX = 1920.0
RACKET_TOLERANCE_FRACTION = 0.15  # of the labelled butt-to-tip length
BODY_TOLERANCE_FRACTION_OF_TORSO = 0.04

CURVE_STEP = 0.05
CURVE_POINTS = 20  # thresholds 0.00 .. 0.95
FRAMES_PER_CLIP = 6
CLIP_MARGIN_FRACTION = 0.05  # frames are spread across the middle 90%

logger = logging.getLogger(__name__)

Point = tuple[float, float]


class _Camel(BaseModel):
    model_config = ConfigDict(alias_generator=to_camel, populate_by_name=True, extra="forbid")


class Label(_Camel):
    clip: str
    frame_idx: int
    # kind -> [x, y]; null means "not visible"; an absent kind was not labelled.
    points: dict[str, Point | None]

    @field_validator("points")
    @classmethod
    def _known_kinds(cls, points: dict) -> dict:
        unknown = set(points) - set(LABEL_KINDS)
        if unknown:
            raise ValueError(f"unknown point kinds: {sorted(unknown)}")
        return points


class Calibration(_Camel):
    clip: str
    ball_radius: float | None = None


@dataclass
class CurvePoint:
    threshold: float
    detections: int
    correct: int
    precision: float | None  # None when nothing is reported at this threshold


@dataclass
class KindResult:
    labelled: int = 0  # labels of this kind, visible or not
    visible: int = 0
    not_visible: int = 0
    detected: int = 0  # visible labels the tracker reported something for
    within_tolerance: int = 0
    unscorable: int = 0  # labels skipped: no ball calibration, or a racket frame missing a click
    false_detections: int = 0  # reported where the person marked "not visible"
    within_tolerance_rate: float | None = None  # over visible labels; a miss counts as a failure
    coverage: float | None = None  # detected / visible
    matched_sides: dict[str, int] = field(default_factory=dict)  # wrist/elbow only
    curve: list[CurvePoint] = field(default_factory=list)


@dataclass
class Report:
    kinds: dict[str, KindResult]


@dataclass
class _Sample:
    """One labelled frame's outcome: what was reported and whether it was right."""

    confidence: float | None  # None: nothing reported
    correct: bool  # meaningful only when confidence is not None


def pick_frame_indices(frame_count: int, per_clip: int = FRAMES_PER_CLIP) -> list[int]:
    """Evenly spaced indices across the middle 90% of the clip."""
    last = frame_count - 1
    spread = 1.0 - 2 * CLIP_MARGIN_FRACTION
    return [
        round((CLIP_MARGIN_FRACTION + spread * k / (per_clip - 1)) * last) for k in range(per_clip)
    ]


def half_frame_ms(timestamps: list[float]) -> float:
    """Half the median frame gap: pipeline/src/renderable.ts `halfFrameMs`.

    Seeking to a frame's exact presentation time can land on the previous frame
    (a browser shows the frame covering that instant, rounding can fall short),
    so stills are fetched half a frame period later.
    """
    deltas = sorted(b - a for a, b in zip(timestamps, timestamps[1:]) if b - a > 0)
    return deltas[len(deltas) // 2] / 2 if deltas else 0.0


def _distance(a: Point, b: Point) -> float:
    return math.hypot(a[0] - b[0], a[1] - b[1])


def _to_px(point: Point, tracks: ClipTracks) -> Point:
    return (point[0] * tracks.video.width, point[1] * tracks.video.height)


def _long_edge(tracks: ClipTracks) -> int:
    return max(tracks.video.width, tracks.video.height)


def _ball_tolerance_px(tracks: ClipTracks, ball_radius: float) -> float:
    floor = BALL_FLOOR_PX * _long_edge(tracks) / BALL_FLOOR_REFERENCE_LONG_EDGE_PX
    return max(BALL_RADIUS_TOLERANCE_FACTOR * ball_radius * _long_edge(tracks), floor)


def _tracked_object(tracks: ClipTracks, name: str, frame_idx: int):
    track = tracks.objects.get(name)
    return track[frame_idx] if track is not None else None


def _ball_sample(label: Point | None, tracks, ball_radius: float | None, frame_idx) -> _Sample:
    obs = _tracked_object(tracks, "ball", frame_idx)
    if obs is None:
        return _Sample(None, False)
    if label is None:
        return _Sample(obs.confidence, False)
    miss_px = _distance(_to_px(label, tracks), _to_px(obs.center, tracks))
    return _Sample(obs.confidence, miss_px <= _ball_tolerance_px(tracks, ball_radius))


def _racket_sample(butt: Point, tip: Point, tracks, frame_idx) -> _Sample:
    obs = _tracked_object(tracks, "racket", frame_idx)
    if obs is None:
        return _Sample(None, False)
    butt_px, tip_px = _to_px(butt, tracks), _to_px(tip, tracks)
    midpoint_px = ((butt_px[0] + tip_px[0]) / 2, (butt_px[1] + tip_px[1]) / 2)
    miss_px = _distance(midpoint_px, _to_px(obs.center, tracks))
    return _Sample(obs.confidence, miss_px <= RACKET_TOLERANCE_FRACTION * _distance(butt_px, tip_px))


def _torso_px(image: list[list[float]], tracks: ClipTracks) -> float:
    def mid(a: int, b: int) -> Point:
        return ((image[a][0] + image[b][0]) / 2, (image[a][1] + image[b][1]) / 2)

    return _distance(
        _to_px(mid(LEFT_SHOULDER, RIGHT_SHOULDER), tracks), _to_px(mid(LEFT_HIP, RIGHT_HIP), tracks)
    )


def _body_sample(kind: str, label: Point | None, tracks, frame_idx) -> tuple[_Sample, str | None]:
    frame = tracks.body[frame_idx]
    if not frame.detected:
        return _Sample(None, False), None
    sides = BODY_LANDMARKS[kind]
    image = frame.image
    if label is None:
        # Nothing to be near: judge the most confident reading the tracker would draw.
        side = max(sides, key=lambda s: image[sides[s]][VISIBILITY_INDEX])
        return _Sample(image[sides[side]][VISIBILITY_INDEX], False), None
    label_px = _to_px(label, tracks)
    side = min(sides, key=lambda s: _distance(label_px, _to_px(image[sides[s]][:2], tracks)))
    landmark = image[sides[side]]
    miss_px = _distance(label_px, _to_px(landmark[:2], tracks))
    tolerance_px = BODY_TOLERANCE_FRACTION_OF_TORSO * _torso_px(image, tracks)
    return _Sample(landmark[VISIBILITY_INDEX], miss_px <= tolerance_px), side


def _curve(samples: list[_Sample]) -> list[CurvePoint]:
    curve = []
    for i in range(CURVE_POINTS):
        threshold = round(i * CURVE_STEP, 2)
        reported = [s for s in samples if s.confidence is not None and s.confidence >= threshold]
        correct = sum(s.correct for s in reported)
        precision = correct / len(reported) if reported else None
        curve.append(CurvePoint(threshold, len(reported), correct, precision))
    return curve


def _summarize(result: KindResult, samples: list[_Sample], visible_flags: list[bool]) -> None:
    for sample, visible in zip(samples, visible_flags):
        result.labelled += 1
        reported = sample.confidence is not None
        if visible:
            result.visible += 1
            result.detected += reported
            result.within_tolerance += reported and sample.correct
        else:
            result.not_visible += 1
            result.false_detections += reported
    if result.visible:
        result.coverage = result.detected / result.visible
        result.within_tolerance_rate = result.within_tolerance / result.visible
    result.curve = _curve(samples)


def score(
    tracks_by_clip: dict[str, ClipTracks],
    labels: list[Label],
    calibrations: dict[str, Calibration],
) -> Report:
    samples: dict[str, list[_Sample]] = {kind: [] for kind in REPORT_KINDS}
    visible: dict[str, list[bool]] = {kind: [] for kind in REPORT_KINDS}
    unscorable = {kind: 0 for kind in REPORT_KINDS}
    sides: dict[str, dict[str, int]] = {kind: {"left": 0, "right": 0} for kind in BODY_LANDMARKS}
    warned_clips: set[str] = set()

    def record(kind: str, sample: _Sample, is_visible: bool) -> None:
        samples[kind].append(sample)
        visible[kind].append(is_visible)

    for label in labels:
        tracks = tracks_by_clip.get(label.clip)
        if tracks is None:
            raise ValueError(f"label for clip {label.clip!r} but no tracks for it")
        if not 0 <= label.frame_idx < len(tracks.body):
            raise ValueError(f"clip {label.clip!r}: frameIdx {label.frame_idx} outside 0..{len(tracks.body) - 1}")
        calibration = calibrations.get(label.clip)
        ball_radius = calibration.ball_radius if calibration else None
        for kind in BODY_LANDMARKS:
            if kind in label.points:
                sample, side = _body_sample(kind, label.points[kind], tracks, label.frame_idx)
                if side is not None and sample.confidence is not None:
                    sides[kind][side] += 1
                record(kind, sample, label.points[kind] is not None)
        if "ball" in label.points:
            point = label.points["ball"]
            if point is not None and ball_radius is None:
                # One bad clip must not abort the whole run: skip, count, warn once.
                unscorable["ball"] += 1
                if label.clip not in warned_clips:
                    warned_clips.add(label.clip)
                    logger.warning("clip %r: ball labels skipped, no ballRadius calibration", label.clip)
            else:
                record("ball", _ball_sample(point, tracks, ball_radius, label.frame_idx), point is not None)
        if "racketButt" in label.points or "racketTip" in label.points:
            butt, tip = label.points.get("racketButt"), label.points.get("racketTip")
            if butt is None or tip is None:
                unscorable["racket"] += 1
            else:
                record("racket", _racket_sample(butt, tip, tracks, label.frame_idx), True)
    kinds = {}
    for kind in REPORT_KINDS:
        if not samples[kind] and not unscorable[kind]:
            continue
        result = KindResult(matched_sides=sides.get(kind, {}), unscorable=unscorable[kind])
        _summarize(result, samples[kind], visible[kind])
        kinds[kind] = result
    return Report(kinds)


def lowest_threshold_at_precision(result: KindResult, target: float) -> float | None:
    """Lowest confidence bar whose precision reaches `target`; None if none does."""
    for point in result.curve:
        if point.precision is not None and point.precision >= target:
            return point.threshold
    return None


# --- commands -------------------------------------------------------------


def _load_tracks(tracks_dir: Path) -> dict[str, ClipTracks]:
    loaded = {}
    for path in sorted(tracks_dir.glob("*.json.gz")):
        clip = path.name.removesuffix(".json.gz")
        loaded[clip] = ClipTracks.model_validate_json(gzip.decompress(path.read_bytes()))
    return loaded


def _load_labels(labels_dir: Path) -> tuple[list[Label], dict[str, Calibration]]:
    labels: list[Label] = []
    calibrations: dict[str, Calibration] = {}
    for path in sorted(labels_dir.glob("*.json")):
        data = json.loads(path.read_text())
        calibration = Calibration.model_validate(data["calibration"])
        calibrations[calibration.clip] = calibration
        labels.extend(Label.model_validate(item) for item in data["labels"])
    return labels, calibrations


def _format(value: float | None) -> str:
    return "n/a" if value is None else f"{value:.3f}"


def print_report(report: Report) -> None:
    for kind, r in report.kinds.items():
        print(
            f"{kind}: labelled={r.labelled} visible={r.visible} not_visible={r.not_visible} "
            f"within_tolerance_rate={_format(r.within_tolerance_rate)} coverage={_format(r.coverage)} "
            f"false_detections={r.false_detections} unscorable={r.unscorable}"
        )
        if r.matched_sides:
            print(f"  matched sides: {r.matched_sides}")
        print("  threshold  detections  precision")
        for p in r.curve:
            print(f"  {p.threshold:9.2f}  {p.detections:10d}  {_format(p.precision):>9}")


def write_frame_list(clips: list[Path], root: Path, out: Path) -> None:
    root = root.resolve()
    entries = []
    for clip in clips:
        resolved = clip.resolve()
        if not resolved.is_relative_to(root):
            raise ValueError(f"{clip} is not under --root {root}")
        timestamps = [f.timestamp_ms for f in decode_frames(resolved)]
        # Timestamps are the presentation times the labelling tool must seek to:
        # on variable-frame-rate clips frameIdx / fps names the wrong instant.
        entries.append(
            {
                "id": resolved.stem,
                "path": resolved.relative_to(root).as_posix(),
                "frameCount": len(timestamps),
                "halfFrameMs": half_frame_ms(timestamps),
                "frames": [
                    {"frameIdx": i, "timestampMs": timestamps[i]}
                    for i in pick_frame_indices(len(timestamps))
                ],
            }
        )
    out.write_text(json.dumps({"clips": entries}, indent=2) + "\n")


def main(argv: list[str] | None = None) -> int:
    argv = sys.argv[1:] if argv is None else argv
    parser = argparse.ArgumentParser(prog="tracker.eval")
    sub = parser.add_subparsers(dest="command", required=True)
    report = sub.add_parser("report", help="score tracks against labels (the default)")
    report.add_argument("tracks_dir", type=Path)
    report.add_argument("labels_dir", type=Path)
    listing = sub.add_parser("frame-list", help="choose the frames to label")
    listing.add_argument("clips", nargs="+", type=Path)
    listing.add_argument("--root", type=Path, required=True, help="repo root; paths are stored relative to it")
    listing.add_argument("--out", type=Path, required=True)
    if argv and argv[0] not in ("report", "frame-list", "-h", "--help"):
        argv = ["report", *argv]  # `python -m tracker.eval <tracks-dir> <labels-dir>`
    args = parser.parse_args(argv)
    logging.basicConfig(level=logging.WARNING, format="warning: %(message)s")

    if args.command == "frame-list":
        write_frame_list(args.clips, args.root, args.out)
        print(f"{len(args.clips)} clips -> {args.out}", file=sys.stderr)
        return 0
    labels, calibrations = _load_labels(args.labels_dir)
    print_report(score(_load_tracks(args.tracks_dir), labels, calibrations))
    return 0


if __name__ == "__main__":
    sys.exit(main())

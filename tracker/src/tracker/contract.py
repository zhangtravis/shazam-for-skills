"""ClipTracks: pydantic mirror of pipeline/src/tracks.ts (the contract authority).

Dump with `model_dump_json(by_alias=True)` for camelCase JSON. Both sides are
tested against pipeline/test/fixtures/tracks-contract-v1.json.
"""

from typing import Annotated, Any, Literal

from pydantic import BaseModel, ConfigDict, Field, model_serializer, model_validator
from pydantic.alias_generators import to_camel

POSE_LANDMARK_COUNT = 33
IMAGE_LANDMARK_WIDTH = 4  # x, y, z, visibility
WORLD_LANDMARK_WIDTH = 3  # x, y, z

Unit = Annotated[float, Field(ge=0, le=1)]


class _Camel(BaseModel):
    model_config = ConfigDict(alias_generator=to_camel, populate_by_name=True, extra="forbid")


class VideoMeta(_Camel):
    width: int = Field(gt=0)
    height: int = Field(gt=0)
    fps: float = Field(gt=0)
    frame_count: int = Field(gt=0)
    duration_ms: float = Field(ge=0)


class BodyFrame(_Camel):
    frame_idx: int
    timestamp_ms: float
    detected: bool
    image: list[list[float]] | None = None
    world: list[list[float]] | None = None

    @model_validator(mode="after")
    def _landmarks_match_detected(self) -> "BodyFrame":
        if not self.detected:
            # Extractor contract: an undetected frame carries NO image/world keys.
            if self.image is not None or self.world is not None:
                raise ValueError("image/world must be absent when detected is false")
            return self
        for name, rows, width in (
            ("image", self.image, IMAGE_LANDMARK_WIDTH),
            ("world", self.world, WORLD_LANDMARK_WIDTH),
        ):
            if rows is None or len(rows) != POSE_LANDMARK_COUNT:
                raise ValueError(f"{name}: expected {POSE_LANDMARK_COUNT} landmarks")
            if any(len(row) != width for row in rows):
                raise ValueError(f"{name}: every landmark must have {width} numbers")
        return self

    @model_serializer(mode="wrap")
    def _omit_absent_landmarks(self, handler: Any) -> dict:
        data = handler(self)
        # Drop by both spellings: handler yields the alias under by_alias=True.
        for key in ("image", "world"):
            if data.get(key, 0) is None:
                del data[key]
        return data


class ObjectObservation(_Camel):
    box: tuple[Unit, Unit, Unit, Unit]  # x, y, w, h, normalized
    center: tuple[Unit, Unit]
    confidence: Unit

    @model_validator(mode="after")
    def _box_inside_image(self) -> "ObjectObservation":
        x, y, w, h = self.box
        # The whole rectangle must lie inside the image, not just its corner.
        if x + w > 1 or y + h > 1:
            raise ValueError("box extends outside the image [0,1]")
        return self


class ClipTracks(_Camel):
    format_version: Literal[1] = 1
    tracker_version: str = Field(min_length=1)
    video: VideoMeta
    body: list[BodyFrame]
    objects: dict[str, list[ObjectObservation | None]] = Field(default_factory=dict)

    @model_validator(mode="after")
    def _lengths_and_indices(self) -> "ClipTracks":
        count = self.video.frame_count
        if len(self.body) != count:
            raise ValueError(f"body: expected length {count} (video.frameCount), got {len(self.body)}")
        for i, frame in enumerate(self.body):
            # Contiguity matters: a gap would silently reassign every later frame.
            if frame.frame_idx != i:
                raise ValueError(f"body[{i}].frameIdx: expected {i} (contiguous from 0), got {frame.frame_idx}")
        for name, track in self.objects.items():
            if len(track) != count:
                raise ValueError(f"objects.{name}: expected length {count} (video.frameCount)")
        return self

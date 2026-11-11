import gzip
import json

import numpy as np

from tracker.cli import main, parse_object_specs

from conftest import write_video


def test_track_writes_valid_gzipped_cliptracks(tmp_path, model_path):
    grey = np.full((240, 320, 3), 128, dtype=np.uint8)
    video = write_video(tmp_path / "v.mkv", [grey] * 4, [0, 33, 67, 100])
    out = tmp_path / "tracks.json.gz"
    assert main(["track", str(video), "--out", str(out), "--model", str(model_path)]) == 0
    data = json.loads(gzip.decompress(out.read_bytes()))
    assert data["formatVersion"] == 1
    assert data["video"]["frameCount"] == 4 == len(data["body"])
    assert data["objects"] == {}


def test_missing_video_returns_error_code(tmp_path, capsys):
    assert main(["track", str(tmp_path / "nope.mp4"), "--out", str(tmp_path / "o.gz")]) == 1
    assert "error:" in capsys.readouterr().err


def test_parse_object_specs():
    assert parse_object_specs(["ball=tennis ball"]) == {"ball": "tennis ball"}


def test_parse_object_specs_rejects_malformed():
    import pytest

    with pytest.raises(ValueError):
        parse_object_specs(["ball"])

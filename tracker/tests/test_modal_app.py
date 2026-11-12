"""modal_app.py is a thin shell around tracker.service; these check the shell's wiring.

No Modal account is needed: defining an App, Image and Functions is lazy and offline.
"""

import ast
import hashlib
import importlib.util
import threading
from collections.abc import Iterator
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from types import ModuleType

import modal
import pytest

from tracker.objects import owlv2
from tracker.track_clip import CONTAINER_MEMORY_BYTES, POSE_MODEL_ENV

from conftest import TRACKER_ROOT

MODAL_APP = TRACKER_ROOT / "modal_app.py"
FETCH_MODEL_TS = TRACKER_ROOT.parent / "scripts" / "fetchModel.ts"
# What the Modal CLI's own environment (`uv tool install modal`) can import.
DEPLOY_TIME_MODULES = {"__future__", "hashlib", "logging", "os", "pathlib", "urllib", "modal"}


@pytest.fixture(scope="module")
def modal_app() -> ModuleType:
    spec = importlib.util.spec_from_file_location("modal_app", MODAL_APP)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def test_top_level_imports_are_only_modal_and_the_standard_library():
    # `modal deploy` executes this file outside the tracker's venv: importing tracker,
    # pydantic or mediapipe at module level would break every deploy.
    imported = set()
    for node in ast.parse(MODAL_APP.read_text()).body:
        if isinstance(node, ast.Import):
            imported |= {alias.name.split(".")[0] for alias in node.names}
        elif isinstance(node, ast.ImportFrom):
            imported.add((node.module or "").split(".")[0])
    assert imported <= DEPLOY_TIME_MODULES


def test_it_defines_the_gpu_job_and_the_submit_endpoint(modal_app):
    assert modal_app.app.name == "skill-issue-tracker"
    assert modal_app.SECRET_NAME == "skill-issue-tracker"
    assert modal_app.GPU == "A10"
    assert modal_app.TRACK_TIMEOUT_SECONDS == 900
    assert isinstance(modal_app.track, modal.Function)
    assert isinstance(modal_app.submit, modal.Function)


def test_the_frame_budget_is_derived_from_this_containers_memory(modal_app):
    # track_clip refuses clips whose decoded frames would not fit; it must size that
    # budget from the memory this app actually requests.
    assert modal_app.TRACK_MEMORY_MIB * 2**20 == CONTAINER_MEMORY_BYTES


def test_the_image_points_the_tracker_at_its_baked_weights(modal_app):
    # modal_app cannot import tracker at module level, so the names are literals: pin them.
    assert set(modal_app.IMAGE_ENV) >= {POSE_MODEL_ENV, owlv2.CHECKPOINT_ENV}
    assert modal_app.IMAGE_ENV[POSE_MODEL_ENV] == modal_app.POSE_MODEL_PATH
    assert modal_app.IMAGE_ENV[owlv2.CHECKPOINT_ENV] == modal_app.OWLV2_DIR


def test_the_baked_weights_are_the_ones_the_rest_of_the_repo_uses(modal_app):
    assert modal_app.POSE_MODEL_URL in FETCH_MODEL_TS.read_text()
    assert modal_app.OWLV2_REPO in owlv2.__doc__
    assert modal_app.OWLV2_REVISION in owlv2.__doc__


class ModelFile(BaseHTTPRequestHandler):
    payload = b"model bytes"

    def do_GET(self):  # noqa: N802 (http.server's naming)
        self.send_response(200)
        self.send_header("Content-Length", str(len(self.payload)))
        self.end_headers()
        self.wfile.write(self.payload)

    def log_message(self, *args):
        pass


@pytest.fixture
def model_url() -> Iterator[str]:
    httpd = ThreadingHTTPServer(("127.0.0.1", 0), ModelFile)
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    try:
        yield f"http://127.0.0.1:{httpd.server_address[1]}/pose.task"
    finally:
        httpd.shutdown()
        httpd.server_close()


def test_a_fetched_file_is_kept_only_when_its_sha256_matches(modal_app, model_url, tmp_path):
    good = hashlib.sha256(ModelFile.payload).hexdigest()
    dest = tmp_path / "models" / "pose.task"
    modal_app.fetch_verified(model_url, good, dest)
    assert dest.read_bytes() == ModelFile.payload

    other = tmp_path / "models" / "other.task"
    with pytest.raises(RuntimeError, match="sha256"):
        modal_app.fetch_verified(model_url, "0" * 64, other)
    assert not other.exists()

"""The tracker on Modal: a GPU tracking job and the authenticated endpoint that starts it.

A thin shell: every decision (auth, validation, the job's order and its error reporting)
lives in tracker.service and is unit-tested without Modal. Deployed by
`npm run deploy-hosted --workspace scripts` (`modal deploy tracker/modal_app.py`);
docs/DEPLOYMENT.md § GPU tracker covers the account, token and secret.

Top-level imports are modal and the standard library only: `modal deploy` runs this file
in the Modal CLI's own environment (`uv tool install modal`), where the tracker package
and its dependencies are absent. tracker.* is imported inside the functions, which run
in the image below.
"""

from __future__ import annotations  # FastAPI's annotations resolve in the container only

import hashlib
import logging
import os
import urllib.request
from pathlib import Path

import modal

APP_NAME = "skill-issue-tracker"
# Holds TRACKER_SUBMIT_TOKEN and TRACKER_CALLBACK_SECRET (tracker.service reads both).
SECRET_NAME = "skill-issue-tracker"
SECRET_KEYS = ["TRACKER_SUBMIT_TOKEN", "TRACKER_CALLBACK_SECRET"]

TRACKER_DIR = Path(__file__).resolve().parent
PYTHON_VERSION = "3.12"  # MediaPipe publishes no 3.13 wheels
UV_VERSION = "0.11.11"

# Weights are fetched while the image builds, never while serving a request. Only what
# the provisional defaults use (tracker.objects.TRACKER_FOR_KIND: OWLv2 for every object)
# is baked in; SAM 3 and TrackNet join only if ADR 0023 picks them. An object routed to a
# tracker without weights fails its job with a clear error in the callback.
MODELS_DIR = "/models"
# The same file scripts/fetchModel.ts downloads (float16 full model, version 1).
POSE_MODEL_URL = (
    "https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_full/float16/1/"
    "pose_landmarker_full.task"
)
POSE_MODEL_SHA256 = "5134a3aad27a58b93da0088d431f366da362b44e3ccfbe3462b3827a839011b1"
POSE_MODEL_PATH = f"{MODELS_DIR}/pose_landmarker_full.task"
# The snapshot tracker/objects/owlv2.py was verified against; a commit hash, so immutable.
OWLV2_REPO = "google/owlv2-base-patch16-ensemble"
OWLV2_REVISION = "cfd3195ba4ea9592eec887ded089f4c08eff231d"
OWLV2_DIR = f"{MODELS_DIR}/owlv2"
OWLV2_FILES = ["*.json", "*.txt", "model.safetensors"]

IMAGE_ENV = {
    "TRACKER_POSE_MODEL": POSE_MODEL_PATH,  # tracker.track_clip.POSE_MODEL_ENV
    "OWLV2_CHECKPOINT": OWLV2_DIR,  # tracker.objects.owlv2.CHECKPOINT_ENV
    "HF_HUB_OFFLINE": "1",  # belt and braces: nothing may reach for the Hub at request time
}

GPU = "A10"  # L4 capacity blocked live verification; pin one class for both inputs.
TRACK_TIMEOUT_SECONDS = 900
# Host memory, MiB. Object trackers hold the whole decoded clip (RGB uint8) at once,
# decoded at most 1920 px on the long edge (tracker.track_clip.MAX_TRACKING_LONG_EDGE):
# 6.2 MB a frame at 1080p, 2.8 MB at 720p. Everything else measured 3.1 GB: the CPU
# stand-in run (body + OWLv2 on two objects, 3 s of 720p30) peaked at 3.34 GB RSS with
# 0.25 GB of frames, and that run also held OWLv2's weights and activations in host RAM,
# which an A10 keeps in GPU memory, so 3.1 GB is an upper bound. 16 GiB (17.2 GB) leaves
# ~12.2 GB for frames after headroom (tracker.track_clip.DECODED_FRAMES_BUDGET_BYTES,
# derived from this number; tests pin the two together): 32 s of 1080p60 or 4K60, 65 s
# at 30 fps. The app records 720p for at most 20 s (1.7 GB). A longer clip gets a clean
# "too long to track" error callback, never an out-of-memory kill.
TRACK_MEMORY_MIB = 16 * 1024


def fetch_verified(url: str, sha256: str, dest: Path) -> None:
    """Download `url` to `dest` only if its bytes hash to `sha256`."""
    with urllib.request.urlopen(url, timeout=300) as response:
        data = response.read()
    digest = hashlib.sha256(data).hexdigest()
    if digest != sha256:
        raise RuntimeError(f"{url}: sha256 {digest} does not match the pinned {sha256}")
    dest.parent.mkdir(parents=True, exist_ok=True)
    dest.write_bytes(data)


def bake_weights() -> None:
    """Image build step: put every model the defaults use under MODELS_DIR."""
    from huggingface_hub import snapshot_download

    fetch_verified(POSE_MODEL_URL, POSE_MODEL_SHA256, Path(POSE_MODEL_PATH))
    snapshot_download(OWLV2_REPO, revision=OWLV2_REVISION, local_dir=OWLV2_DIR, allow_patterns=OWLV2_FILES)


image = (
    modal.Image.debian_slim(python_version=PYTHON_VERSION)
    # MediaPipe also loads libEGL even with CPU pose inference; debian-slim lacks it.
    .apt_install("libgl1", "libegl1", "libglib2.0-0")
    # Dependencies exactly as tracker/uv.lock pins them; the project itself is added below.
    .uv_sync(str(TRACKER_DIR), extras=["gpu", "serve"], uv_version=UV_VERSION)
    # MediaPipe C bindings load OpenGL ES even for CPU inference.
    .apt_install("libgles2")
    .run_function(bake_weights)
    .env(IMAGE_ENV)
    # Last, so a code change does not rebuild the layers above. /root is on PYTHONPATH.
    .add_local_dir(TRACKER_DIR / "src" / "tracker", "/root/tracker", ignore=["**/__pycache__", "**/*.pyc"])
)

with image.imports():
    import fastapi
    from fastapi.responses import JSONResponse

app = modal.App(APP_NAME)
secret = modal.Secret.from_name(SECRET_NAME, required_keys=SECRET_KEYS)


@app.function(image=image, gpu=GPU, timeout=TRACK_TIMEOUT_SECONDS, memory=TRACK_MEMORY_MIB, secrets=[secret])
def track(payload: dict) -> dict:
    """One clip, end to end. No Modal retries: a retry would track (and bill) the clip twice.

    Returns the job's report ({clipId, status, trackerVersion, gpuSeconds}), which a direct
    `.remote()` caller with `callbackUrl: null` reads instead of a callback.
    """
    from tracker.service import CALLBACK_SECRET_ENV, UrllibHttpClient, parse_track_request, run_job

    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(name)s: %(message)s")
    return run_job(parse_track_request(payload), UrllibHttpClient(), callback_secret=os.environ[CALLBACK_SECRET_ENV])


@app.function(image=image, secrets=[secret])  # CPU only: it validates and spawns, nothing more
@modal.fastapi_endpoint(method="POST")
async def submit(request: fastapi.Request) -> JSONResponse:
    from tracker.service import SUBMIT_TOKEN_ENV, handle_submit

    async def spawn(payload: dict) -> str:
        call = await track.spawn.aio(payload)
        return call.object_id

    response = await handle_submit(
        request.headers.get("authorization"),
        await request.body(),
        expected_token=os.environ.get(SUBMIT_TOKEN_ENV, ""),
        spawn=spawn,
    )
    return JSONResponse(status_code=response.status, content=response.body)

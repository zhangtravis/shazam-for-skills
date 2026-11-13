"""Job progress: the tracker's stage events, turned into stage timings and a progress bar.

`track_clip` reports `(stage, done, total)` as it works and `run_job` adds the download
and the upload around it. Two listeners consume the same events:
- `StageTimer`: seconds spent in each stage, returned in the job report as
  `stageSeconds` beside `gpuSeconds`, so a slow job says where its time went.
- `ProgressReporter`: sends the job's overall fraction to the API from a background
  thread, at most once per interval, so the app can draw a real bar while the job runs.
  Progress is best-effort: a failed send never slows or fails the job.
"""

import logging
import threading
from collections.abc import Callable

logger = logging.getLogger(__name__)

DOWNLOAD = "download"
DECODE = "decode"
BODY = "body"
LOAD = "load"  # importing torch and loading object-model weights: a fresh container's cost
OBJECTS = "objects"
UPLOAD = "upload"
STAGE_ORDER = (DOWNLOAD, DECODE, BODY, LOAD, OBJECTS, UPLOAD)

# Each stage's share of a typical job's wall time, so the bar moves at a steady pace.
# PROVISIONAL, from the A10 measurements of 2026-11-12 (tracker/README.md § Speed) for
# a 100-250 frame 1080p clip in a fresh container: download ~1.5 s, decode 1.2-2.8 s,
# body 1.3-3.1 s, load ~7.8 s, objects 3.4-8.0 s, upload <1 s. Recalibrate from the
# stageSeconds of real jobs.
STAGE_WEIGHTS: dict[str, float] = {DOWNLOAD: 0.08, DECODE: 0.12, BODY: 0.12, LOAD: 0.4, OBJECTS: 0.25, UPLOAD: 0.03}

FRACTION_DECIMALS = 3
SECONDS_DECIMALS = 1

# (stage, units done, units in the stage). Called often (every body frame): listeners
# must be cheap.
ProgressFn = Callable[[str, int, int], None]


def ignore_progress(stage: str, done: int, total: int) -> None:
    """The listener when nobody is listening."""


def fan_out(*listeners: ProgressFn | None) -> ProgressFn:
    """One listener that calls each given listener in turn (None entries are skipped)."""
    active = [listener for listener in listeners if listener is not None]

    def notify(stage: str, done: int, total: int) -> None:
        for listener in active:
            listener(stage, done, total)

    return notify


def overall_fraction(stage: str, done: int, total: int) -> float:
    """How far through the whole job `done` of `total` in `stage` is, in [0, 1].

    `total` can be an estimate (a container's frame count), so `done` is clamped to it.
    """
    if stage not in STAGE_WEIGHTS:
        raise ValueError(f"unknown progress stage {stage!r}; known: {', '.join(STAGE_ORDER)}")
    index = STAGE_ORDER.index(stage)
    finished = sum(STAGE_WEIGHTS[earlier] for earlier in STAGE_ORDER[:index])
    within = min(max(done / total, 0.0), 1.0) if total > 0 else 0.0
    return round(min(finished + STAGE_WEIGHTS[stage] * within, 1.0), FRACTION_DECIMALS)


class StageTimer:
    """Seconds per stage, from stage changes only: reads the clock once per change."""

    def __init__(self, clock: Callable[[], float]):
        self._clock = clock
        self._current: str | None = None
        self._entered_at = 0.0
        self._started_at: float | None = None
        self._stopped_at: float | None = None
        self._seconds: dict[str, float] = {}

    def __call__(self, stage: str, done: int, total: int) -> None:
        if stage != self._current:
            self.enter(stage)

    def enter(self, stage: str) -> None:
        self._switch(stage)

    def stop(self) -> None:
        self._switch(None)
        self._stopped_at = self._entered_at

    def _switch(self, stage: str | None) -> None:
        now = self._clock()
        if self._started_at is None:
            self._started_at = now
        if self._current is not None:
            self._seconds[self._current] = self._seconds.get(self._current, 0.0) + now - self._entered_at
        self._current, self._entered_at = stage, now

    def total_seconds(self) -> float:
        if self._started_at is None or self._stopped_at is None:
            raise RuntimeError("the timer has not been started and stopped")
        return round(self._stopped_at - self._started_at, SECONDS_DECIMALS)

    def seconds(self) -> dict[str, float]:
        """Stages entered so far, in job order, rounded to a tenth of a second."""
        return {stage: round(self._seconds[stage], SECONDS_DECIMALS) for stage in STAGE_ORDER if stage in self._seconds}


# Sends (stage, overall fraction). Raises on failure; an exception with an integer
# `status` in 400-499 means the receiver refuses progress for good (an API older than
# progress reporting answers 400), so the reporter stops trying.
SendFn = Callable[[str, float], None]

PROGRESS_INTERVAL_SECONDS = 1.0
# Consecutive failed sends (timeouts, 5xx) before the reporter gives up for this job.
MAX_SEND_FAILURES = 3
# How long close() waits for a send already in flight. Short on purpose: it delays the
# final callback, and a progress report landing after that callback changes nothing
# (the api records progress only while the attempt is still `tracking`).
CLOSE_TIMEOUT_SECONDS = 1.0


class ProgressReporter:
    """Keeps only the latest progress and sends it when it changed, from its own thread.

    The job thread only stores a value (a lock, no I/O), so a slow API never slows
    tracking. A send already in flight when the job ends is waited for up to
    CLOSE_TIMEOUT_SECONDS; one that lands after the final callback is ignored by the api.
    """

    def __init__(self, send: SendFn, interval_seconds: float = PROGRESS_INTERVAL_SECONDS):
        self._send = send
        self._interval = interval_seconds
        self._lock = threading.Lock()
        self._latest: tuple[str, float] | None = None
        self._last_sent: tuple[str, float] | None = None
        self._failures = 0
        self._given_up = False
        self._wake = threading.Event()
        self._stop = threading.Event()
        self._thread: threading.Thread | None = None

    def __call__(self, stage: str, done: int, total: int) -> None:
        update = (stage, overall_fraction(stage, done, total))
        with self._lock:
            self._latest = update
        self._wake.set()

    def start(self) -> "ProgressReporter":
        self._thread = threading.Thread(target=self._run, name="progress-reporter", daemon=True)
        self._thread.start()
        return self

    def close(self) -> None:
        """Stop sending. Whatever was not yet sent is dropped: the job's callback follows."""
        self._stop.set()
        self._wake.set()
        if self._thread is not None:
            self._thread.join(CLOSE_TIMEOUT_SECONDS)

    def send_pending(self) -> None:
        """Send the latest progress if it changed since the last send (the thread's one step)."""
        with self._lock:
            update = self._latest
        if self._given_up or update is None or update == self._last_sent:
            return
        try:
            self._send(*update)
        except Exception as err:
            self._failures += 1
            status = getattr(err, "status", None)
            refused = isinstance(status, int) and 400 <= status < 500
            if refused or self._failures >= MAX_SEND_FAILURES:
                self._given_up = True
                logger.warning("progress reporting stopped for this job: %s", err)
            return
        self._failures = 0
        self._last_sent = update

    def _run(self) -> None:
        while not self._stop.is_set():
            self._wake.wait()
            self._wake.clear()
            if self._stop.is_set():
                return
            self.send_pending()
            # Throttle: at most one send per interval, however often the job reports.
            self._stop.wait(self._interval)

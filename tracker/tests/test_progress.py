import threading

import pytest

from tracker.progress import (
    BODY,
    DECODE,
    DOWNLOAD,
    MAX_SEND_FAILURES,
    OBJECTS,
    STAGE_ORDER,
    STAGE_WEIGHTS,
    UPLOAD,
    ProgressReporter,
    StageTimer,
    fan_out,
    overall_fraction,
)
from tracker.service import HttpError


class TickingClock:
    """Each read returns the next of the given readings."""

    def __init__(self, *readings: float):
        self.readings = list(readings)

    def __call__(self) -> float:
        return self.readings.pop(0)


# --- overall_fraction -----------------------------------------------------------------------


def test_the_stage_weights_cover_the_whole_job_in_order():
    assert tuple(STAGE_WEIGHTS) == STAGE_ORDER
    assert sum(STAGE_WEIGHTS.values()) == pytest.approx(1.0)
    assert all(weight > 0 for weight in STAGE_WEIGHTS.values())


def test_fraction_starts_at_zero_and_ends_at_one():
    assert overall_fraction(DOWNLOAD, 0, 1) == 0.0
    assert overall_fraction(UPLOAD, 1, 1) == 1.0


def test_fraction_adds_finished_stages_to_the_share_of_the_current_one():
    finished = sum(STAGE_WEIGHTS[stage] for stage in STAGE_ORDER[: STAGE_ORDER.index(OBJECTS)])
    assert overall_fraction(OBJECTS, 50, 100) == pytest.approx(finished + STAGE_WEIGHTS[OBJECTS] / 2, abs=1e-3)


def test_fraction_never_goes_backwards_across_a_stage_boundary():
    fractions = [overall_fraction(stage, done, 10) for stage in STAGE_ORDER for done in range(11)]
    assert fractions == sorted(fractions)


def test_an_estimated_total_that_is_too_small_is_clamped_to_the_stage():
    # A container's frame count is an estimate; decoding can find more frames.
    assert overall_fraction(DECODE, 120, 100) == overall_fraction(DECODE, 100, 100)


def test_a_stage_with_no_units_counts_as_just_started():
    assert overall_fraction(BODY, 0, 0) == overall_fraction(BODY, 0, 10)


def test_an_unknown_stage_fails_loudly():
    with pytest.raises(ValueError, match="unknown progress stage"):
        overall_fraction("warming", 0, 1)


# --- StageTimer -----------------------------------------------------------------------------


def test_stage_timer_attributes_time_between_changes_to_each_stage():
    timer = StageTimer(TickingClock(10.0, 11.5, 14.0, 20.25, 21.0))
    timer.enter(DOWNLOAD)
    timer(DECODE, 0, 10)
    timer(DECODE, 5, 10)  # same stage: no clock read
    timer(BODY, 0, 10)
    timer.enter(UPLOAD)
    timer.stop()
    assert timer.seconds() == {DOWNLOAD: 1.5, DECODE: 2.5, BODY: 6.2, UPLOAD: 0.8}
    assert timer.total_seconds() == 11.0


def test_stage_timer_lists_stages_in_job_order_and_sums_a_stage_entered_twice():
    timer = StageTimer(TickingClock(0.0, 1.0, 3.0, 4.0))
    timer.enter(BODY)
    timer.enter(DOWNLOAD)
    timer.enter(BODY)
    timer.stop()
    assert list(timer.seconds()) == [DOWNLOAD, BODY]
    assert timer.seconds()[BODY] == 2.0


def test_stage_timer_total_needs_a_start_and_a_stop():
    with pytest.raises(RuntimeError):
        StageTimer(TickingClock()).total_seconds()


# --- fan_out --------------------------------------------------------------------------------


def test_fan_out_calls_every_listener_and_skips_none():
    seen_a, seen_b = [], []
    notify = fan_out(lambda *event: seen_a.append(event), None, lambda *event: seen_b.append(event))
    notify(BODY, 3, 10)
    assert seen_a == seen_b == [(BODY, 3, 10)]


# --- ProgressReporter -----------------------------------------------------------------------


class RecordingSend:
    def __init__(self, failures: list[Exception] | None = None):
        self.sent: list[tuple[str, float]] = []
        self.failures = list(failures or [])

    def __call__(self, stage: str, fraction: float) -> None:
        if self.failures:
            raise self.failures.pop(0)
        self.sent.append((stage, fraction))


def test_reporter_sends_only_the_latest_progress_and_only_when_it_changed():
    send = RecordingSend()
    reporter = ProgressReporter(send)
    reporter.send_pending()  # nothing yet
    reporter(BODY, 1, 10)
    reporter(BODY, 2, 10)
    reporter.send_pending()
    reporter.send_pending()  # unchanged: not sent again
    assert send.sent == [(BODY, overall_fraction(BODY, 2, 10))]


def test_reporter_retries_a_transient_failure_on_the_next_step():
    send = RecordingSend(failures=[HttpError("POST", 503, "unavailable")])
    reporter = ProgressReporter(send)
    reporter(BODY, 1, 10)
    reporter.send_pending()
    reporter.send_pending()
    assert send.sent == [(BODY, overall_fraction(BODY, 1, 10))]


def test_reporter_stops_for_good_when_the_api_refuses_progress():
    # An API deployed before progress reporting answers 400 to the unknown event.
    send = RecordingSend(failures=[HttpError("POST", 400, "invalid tracker callback")])
    reporter = ProgressReporter(send)
    reporter(BODY, 1, 10)
    reporter.send_pending()
    reporter(BODY, 2, 10)
    reporter.send_pending()
    assert send.sent == []


def test_reporter_gives_up_after_repeated_transient_failures():
    send = RecordingSend(failures=[TimeoutError("slow")] * MAX_SEND_FAILURES)
    reporter = ProgressReporter(send)
    for done in range(MAX_SEND_FAILURES + 1):
        reporter(BODY, done, 10)
        reporter.send_pending()
    assert send.sent == []


def test_reporter_thread_sends_in_the_background_and_closes_promptly():
    sent = threading.Event()
    seen: list[tuple[str, float]] = []

    def send(stage: str, fraction: float) -> None:
        seen.append((stage, fraction))
        sent.set()

    reporter = ProgressReporter(send, interval_seconds=0.0).start()
    reporter(OBJECTS, 4, 8)
    assert sent.wait(timeout=5)
    reporter.close()
    assert seen[0] == (OBJECTS, overall_fraction(OBJECTS, 4, 8))
    assert reporter._thread is not None and not reporter._thread.is_alive()


def test_closing_a_reporter_that_never_started_is_harmless():
    ProgressReporter(RecordingSend()).close()

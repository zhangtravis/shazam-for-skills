"""Confidence bars for drawing tracked things on screen (read by plan 3).

Trackers report everything above their own floor (tracker.objects.base.MIN_CONFIDENCE);
these are the higher bars below which an observation is not drawn.

PROVISIONAL until ADR 0023 (Task 5) measures the candidates: Task 5 sets each to the
lowest threshold whose precision is at least 0.95 on the hand-labelled set.
"""

DRAW_CONFIDENCE: dict[str, float] = {"ball": 0.5, "racket": 0.5, "body": 0.5}

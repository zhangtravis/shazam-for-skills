"""Object trackers behind one interface (`tracker.objects.base.ObjectTracker`).

`get_object_tracker(name)` builds a tracker by registry key without loading its
model; weights load on the first `track()` call. `TRACKER_FOR_KIND` says which
tracker serves each kind of object.
"""

import functools
from collections.abc import Callable

from tracker.objects.base import ObjectTracker
from tracker.objects.owlv2 import Owlv2Tracker
from tracker.objects.sam3 import Sam3Tracker
from tracker.objects.tracknet import TrackNetTracker

_REGISTRY: dict[str, Callable[[], ObjectTracker]] = {
    Owlv2Tracker.name: Owlv2Tracker,
    Sam3Tracker.name: Sam3Tracker,
    TrackNetTracker.name: TrackNetTracker,
}

# PROVISIONAL until ADR 0023 (Task 5) measures the candidates on the labelled set.
# OWLv2 everywhere for now: it is Apache 2.0, while SAM 3's custom "SAM License"
# is not yet confirmed for commercial use, and the spec forbids depending on it
# unconfirmed. "default" covers any object kind without its own entry.
TRACKER_FOR_KIND: dict[str, str] = {"default": "owlv2", "ball": "owlv2"}


@functools.cache
def get_object_tracker(name: str) -> ObjectTracker:
    """The tracker registered as `name`; one instance per process, so its weights load once.

    A warm server container tracks many clips; reloading weights per clip (or per
    object, when ball and racket share a tracker) would waste GPU memory and time.
    """
    try:
        factory = _REGISTRY[name]
    except KeyError:
        raise KeyError(f"unknown object tracker {name!r}; known: {', '.join(sorted(_REGISTRY))}") from None
    return factory()


__all__ = ["TRACKER_FOR_KIND", "ObjectTracker", "get_object_tracker"]

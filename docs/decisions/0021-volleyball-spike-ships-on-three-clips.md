# 0021 - The volleyball spike ships on three reference clips, below ADR 0011's floor

**Date:** 2026-10-07
**Status:** Accepted, then WITHDRAWN from the v1 release on 2026-10-15. The
reasoning below stands and is what to re-read when the movement comes back;
what changed is the release it ships in, not the analysis. The code lives on
branch `volleyball-spike` (commit b5a935f), its reference clips, band and
extractions are still in the database untouched, and `GET /v1/skills` now
filters to skills the running build has a file for, so nothing offers it.
**Supersedes nothing. Narrows:** ADR 0011 (five clips minimum for a band)

## Context

ADR 0011 sets a floor of five curated clips per reference band, and the ingest
script prints a loud warning below it. The volleyball spike ships with three.

That is not impatience. It is the measured yield of the search.

A usable spike clip has to satisfy six things at once: one athlete in frame, a
static camera, the whole body visible, side-on, exactly one repetition, and a
ball actually struck. Ten harvest queries across three languages returned 31
distinct videos, screened by contact sheet:

| Rejected for | Count |
|---|---|
| Team practice or match footage - many players, subject small | 11 |
| Broadcast - cuts, pans, zooms, crowd | 4 |
| Lecture, diagram or frame-by-frame scrub, not continuous footage | 4 |
| Resolution too low for MediaPipe (480x272, 640x360 letterboxed) | 3 |
| Approach-jump drills with no ball struck | 4 |
| Usable | 5 |

Of the five usable clips, one (`torq-spike-b`) measures **coronal** at -21
degrees of yaw while the other four are sagittal, so pooling it would build the
mixed-view band that issue #40 is open about for golf. It is held out.

The structural finding, consistent across all ten harvests: only
single-athlete **instructional** footage qualifies, and instructional channels
teach the *approach*, so they rarely film a complete spike with a ball.
`elevate-a` is a four-second exception inside a fourteen-minute approach
tutorial. Searching wider does not help - the last three queries returned
mostly videos earlier harvests had already seen.

## Decision

Ship `volleyball-spike` with a band built from three clips, and say so
everywhere a reader could mistake it for a calibrated band.

The three are `elevate-a`, `torq-approach-a` and `torq-outside-lefty`: three
different athletes, two sources, one left-handed, playback rates spanning
roughly 8x.

## Consequences

- **The band is a smoke-test artifact, not a reference.** `rebuildBand` already
  prints exactly that below the floor, and the warning stays. Do not show its
  coaching to anyone outside the team.
- **`kneeBendAtPlant` is the weakest metric**: 69 to 121 degrees across three
  clips, a standard deviation of 24. Its tolerance (25, ceiling 50) is wide
  enough to be nearly unfalsifiable. It is declared anyway because the plant is
  the phase a coach would talk about first, and because a wide band that
  flags nothing is better than a narrow band that flags everyone. Tighten it
  when there are more clips, not before.
- **Two metrics are already tight**: `reachAtContact` spans 1.70-2.04 torso
  lengths and `elbowExtensionAtContact` 136.5-148.6 degrees across three
  athletes at three playback speeds. Those are the two worth trusting.
- **The way out is not more searching.** It is footage filmed on purpose: a
  phone on a tripod, side-on, one athlete, five reps. Ten minutes of that beats
  another ten harvests. That is the recommended next step, not an eleventh
  query.

## Alternatives considered

**Ship the approach jump instead.** Four clips qualify for it, since the two
rejected drill clips are approach jumps. Rejected: it is a different movement
from the one a user filming a spike wants coached, and the two real spikes
would then be graded on a band that excludes the hit entirely.

**Wait for five.** Rejected: the search is exhausted, and the three clips are
enough to prove the detector, the skill file and the end-to-end path. Holding
the work unmerged would mean losing the measurement context that produced it.

**Pool all five including the coronal clip.** Rejected: issue #40 exists
because golf did this. A mixed-view band moves the mean without saying so.

# 0001. Pose extraction runs server-side, not on-device

**Date:** 2026-07-29
**Status:** Accepted — reversed by [0015](0015-on-device-ios-extraction.md); extraction now runs
on-device. Kept as an accurate record of why off-device was the right call at the time.
**Deciders:** Travis

## Context

The hackathon build extracted pose on-device by loading `scripts/extract.html` into a WebView
from a laptop-hosted static server over the LAN, addressed by a DHCP IP. The app could not
analyze anything unless a specific MacBook was awake, on the same wifi, running `npm run server`.

That is not a product. It also meant the analysis existed twice: once in the browser harness
for reference clips, once on-device for attempts.

## Decision

Pose extraction happens on the server. The app uploads a clip and never runs a pose model.

Consequently the app becomes a thin client: authenticate, record, upload, subscribe, render.
No MediaPipe, no WebView, no landmark math, no `pipeline` in the bundle.

## Consequences

**Good**

- One extraction runtime instead of two. One place to log, version, profile, and debug.
- No native ML module to own on iOS or Android.
- Works on any phone regardless of hardware.
- Removes the entire class of "it works on my device" bugs.
- The framework choice for the app becomes low-stakes (see [0004](0004-react-native-expo.md)).

**Bad**

- Per-analysis compute cost, where on-device was free at the margin.
- Video upload time, and users record large clips (v1's real attempts were 4K `.MOV`).
- The UX becomes asynchronous. "Instant feedback" is no longer literally true; the target is
  p50 under 30s, p95 under 60s for a 10s 720p clip.
- Requires a job queue, workers, and a result-delivery mechanism that none of the client-side
  design needed.

## Alternatives considered

**Native on-device extraction** (a MediaPipe Tasks native module plus an Expo config plugin).
Honors the original "instant, offline, zero marginal cost" thesis. Rejected for a two-person
part-time team: it means owning platform-specific native code on two platforms, and the Node
extraction path for reference clips would still have to exist alongside it. Highest platform
risk for the least architectural simplification.

**Hybrid** (on-device for a fast preview, server for the authoritative result). Rejected as
strictly more work than either pure option, for an MVP that has not yet validated that anyone
wants the feature.

## Revisit if

Compute cost per analysis becomes the dominant cost, or async latency measurably hurts
retention. Both are measurable, so this is a decision with a real trigger rather than a
permanent one.

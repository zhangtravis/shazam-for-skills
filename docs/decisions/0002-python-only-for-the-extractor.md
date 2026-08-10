# 0002. Python for the pose extractor, TypeScript for everything else

**Date:** 2026-07-29
**Status:** Accepted — production extraction moved on-device per
[0015](0015-on-device-ios-extraction.md); Python is kept per that same ADR for comparison/reference
tooling, not deleted.
**Deciders:** Travis, Richard (confirmed — it touches `scripts/`)

## Context

[0001](0001-server-side-pose-extraction.md) made extraction a permanent production dependency
rather than a laptop script. Today extraction works by launching a real Chromium browser via
Playwright, loading `extract.html` from a local HTTP server, and calling
`window.extractLandmarks()` inside the page, where MediaPipe's JavaScript build runs under WASM.

That is fine for a script that runs once on four curated clips. As a production path it means
every user attempt depends on: worker → headless browser → local HTTP server → WASM module →
GPU context. `docs/ARCHITECTURE.md` already flags it as a "known-fragile path" and warns about
`WebGL: CONTEXT_LOST_WEBGL`, which is a browser losing its GPU context under memory pressure.
That is the normal condition of a server running concurrent jobs.

The failure mode to fear here is silence, not crashes. The previous build hit a `PoseLandmarker`
timestamp bug where every clip after the first returned **zero detections with no error at all**.

Notably, `docs/ARCHITECTURE.md` independently names the fallback for this path as "a pure-Node ML
runtime ... or MediaPipe's Python binding."

## Decision

One Python service, `extractor/`, doing exactly one job: video in, landmarks out, plus the
annotated video render. It uses MediaPipe's native Python binding. No browser, no HTTP server,
no WASM, no GPU context.

Everything else stays TypeScript, including the API service, both workers, and all pipeline math.

The interface is a single JSON shape, `FrameLandmarks[]`, identical to what `pipeline/` already
consumes. No TypeScript code needs to know Python exists.

## Consequences

**Good**

- Removes the browser, the static server, and the WASM/WebGL layer from the production path.
- Native MediaPipe is the reference implementation; the JS build is a port of it.
- Decoding happens exactly once. See below.
- The boundary is narrow and testable: feed it a clip, compare landmarks to the existing
  `pipeline/test/fixtures/real-clip-*.json` fixtures.

**Bad**

- Two languages, two toolchains, two CI lanes, two dependency stories.
- A Python service is one more thing to containerize, deploy, and monitor.
- Contributors need both toolchains installed to run the full e2e path.

## Why the boundary is drawn at landmarks specifically

Decoding video is the most expensive step in the job, and it should happen once.

The extractor decodes frame N, runs pose on it, draws the skeleton on those same pixels, and
writes to the encoder. One pass. If extraction and rendering were split across languages,
TypeScript would have to re-open the file and decode every frame again purely to draw on it.

Handing decoded frames across the boundary instead is worse, not better: a 720p RGB frame is
about 2.7 MB raw, so a 300-frame clip is roughly 800 MB through a pipe or onto disk. Landmarks
for the same clip are kilobytes.

**Landmarks are kilobytes, pixels are gigabytes. The language boundary goes where the data is
small.**

Re-rendering later never re-runs the pose model, because a skeleton overlay needs zero source
pixels — it is drawn entirely from landmark coordinates. Draw transparent overlay frames from
the stored landmarks, then composite in one ffmpeg pass:

```
ffmpeg -i source.mp4 -i overlay_%04d.png -filter_complex overlay out.mp4
```

This preserves the principle the schema already gets right: re-derive, never re-extract.

**Stills stay in TypeScript.** `scripts/renderExtractionStills.ts` already renders them with
`canvas`, and four frames can be seeked directly, which is cheap. Only full-video rendering
would have doubled the decode.

## Alternatives considered

**All TypeScript.** Keep every line of existing work and replace headless Chromium with
`tfjs-node` BlazePose or MediaPipe WASM under Node. One language, one toolchain, zero rewrite.
Rejected because it bets production reliability on exactly the thing `docs/ARCHITECTURE.md` is
already unsure about. Worth revisiting if the Python service proves to be more operational
burden than the browser was.

**All Python.** Port `pipeline/` (about 1,500 lines plus tests) using the TypeScript as spec;
the real-clip fixtures are JSON and move unchanged. Strongest single-language story and the best
MLE artifact. Rejected because it discards correct, tested, regression-anchored work to gain
consistency in a codebase that has no other Python in it.

## Revisit if

The two-toolchain cost exceeds the reliability gain, or a Node-side pose runtime becomes
demonstrably production-solid.

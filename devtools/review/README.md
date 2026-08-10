# review

A local web UI for seeing what the pipeline actually did, one stage at a
time - for human QA, not a testing framework, not part of the product. Built
to answer: for this reference clip or attempt (or a clip you just uploaded),
exactly which pipeline stage is the result going wrong at?

Three tabs, all sharing one stage-flowchart view:

- **Reference clips** / **Attempts** - pick one from the list, see every
  pipeline stage it went through as its own card: pose extraction (with a
  scrubbable frame-by-frame skeleton-overlay player - see "Reading the
  skeleton overlay" below), canonicalization,
  laterality resolution, the validity gates, feature extraction (with a
  time-series chart of the whole clip, phase markers included), phase
  detection, phase metrics, diff vs. the reference band, and - for
  attempts - coaching feedback and the final rendered stills. Reference
  clips and attempts are re-derived live from their stored
  `pose_extractions.landmarks` (`GET /api/reference-clips/:id/stages`,
  `GET /api/attempts/:id/stages`) - no pipeline changes needed to get this,
  and it stays correct automatically if the pipeline code changes later.
- **Live run** - pick a video file from disk, press "Run through pipeline",
  and watch the same flowchart fill in stage by stage as the real pipeline
  actually runs against it (`POST /api/live-run`, streamed over
  Server-Sent Events). This is a real run, not a simulation, and persists
  the result exactly like a real attempt - it'll show up in the Attempts
  tab afterward too. Extraction goes through `scripts/pythonExtraction.ts`
  (the deprecated Python path, ADR 0015) since this tool runs on a laptop,
  not a phone - it does not exercise the app's on-device extraction path.

## Reading the skeleton overlay

The overlay draws **all 33 landmarks the model emitted**, split into two
styles:

- **solid** - visibility >= 0.5, the bar `pipeline/src/metrics.ts` requires
  before it will trust a landmark's coordinates in a metric.
- **dashed + dimmed** - below that bar. Still tracked, just not trusted
  numerically.

MediaPipe's `visibility` scores "is this joint unoccluded in the image",
**not** "is this estimate any good". On a side-view clip the far arm is
occluded by the torso for the whole clip, so it sits under 0.5 throughout
(measured on `pipeline/test/fixtures/real-clip-free-throw-right.json`: the
left elbow averages 0.16 and never once clears 0.5) while the model keeps
emitting stable coordinates for it - left/right upper-arm lengths agree
within ~7%, and both wobble by the same ~10% frame to frame. Dropping those
landmarks made the entire far arm disappear, which reads as "the pose model
lost the arm" when it hadn't.

The **"hide landmarks below 0.5 visibility"** checkbox reproduces the gated
view - i.e. the subset the metrics stage actually gets to work with.
Toggling it is the quickest way to separate *"the model lost this joint"*
from *"the model tracked it but can't see it"*: a joint that vanishes when
ticked is merely occluded; one that's missing in **both** views is genuinely
undetected and a real extraction problem.

## Running it

Needs `SUPABASE_URL`/`SUPABASE_SECRET_KEY`/`ANTHROPIC_API_KEY` in
`scripts/.env` (this tool reads that file directly rather than keeping its
own copy of the same credentials).

```
npm run start --workspace devtools-review
```

Then open `http://localhost:4500` (override with `REVIEW_PORT`). The first
Live-run upload lazily opens one shared headless Chromium tab (via
Playwright, same extraction harness `mocapWorker.ts` uses) that stays open
for the server process's lifetime - don't be surprised to see a Chromium
process alongside it once you've used Live run.

## How it works

`server.ts` is a small Node HTTP server - no framework, no build step -
serving a static vanilla-JS page (`public/`) plus JSON/SSE endpoints backed
directly by `SupabaseStore('service')`. It reads with the service-role key
(bypasses RLS, same as every other `scripts/` tool) and mints short-lived
signed URLs per request for video/stills.

`stages.ts` is the one place stage-by-stage logic lives: `runStages(frames,
opts, onStage?)` calls the exact same pipeline functions
`pipeline/src/analyzeAttempt.ts` calls, in the same order, just capturing
every intermediate value instead of only pass/fail. The same function
serves both the synchronous "re-derive from stored landmarks" tabs and the
SSE-streamed Live run tab - zero duplicated pipeline logic between them.

Reference clips/attempts are read-only, re-derived on the fly, never
written back. Live run is the one path that writes to Supabase (via the
same `SupabaseStore` calls `mocapWorker.ts`/`coachWorker.ts` use) - use the
`scripts/` CLI tools (`extract-references`, `analyze-attempt`, ...) for
batch/offline production of the same data.

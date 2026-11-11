# Server Tracking Implementation Plan (plan 1 of 3)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every attempt and every reference clip is tracked from the full video on a GPU server
(body, plus ball and racket for the two tennis skills), the four live skills keep working end to
end on the new tracks, and tennis contact is measured from the ball meeting the racket.

**Architecture:** A new Python workspace `tracker/` runs on Modal. It decodes the video, runs
MediaPipe Pose (the same 33-landmark contract `pipeline/` already reads) plus the object trackers a
skill declares, and writes one gzipped `ClipTracks` JSON to a signed Storage URL it is handed. The
`api` mints those URLs, submits the job, and receives a callback; it then runs the existing
`analyzeAttempt` on the new tracks and enqueues coaching exactly as `submit-extraction` does today.
The phone uploads the video instead of extracting, and still renders stills from its local copy.

**Tech Stack:** Python 3.12 + uv + PyAV + MediaPipe + PyTorch (tracker), Modal (GPU host), the
existing TypeScript workspaces (pipeline, api, supabase-client, scripts, app), Supabase.

**Spec:** `docs/superpowers/specs/2026-11-11-whole-video-coaching-design.md`, decisions
`docs/decisions/0022-gpu-server-tracking.md`.

**Later plans (written once this one lands, because they build on its track format and model
choices):** plan 2, whole-clip comparison; plan 3, drawn coaching and the fix screens.

## Global Constraints

- `pipeline/` stays pure: no filesystem, network or Node-only imports.
- Every storage path goes through `supabase-client/src/paths.ts`; every Supabase call through
  `SupabaseStore` / `QueueStore`. **`tracker/` never talks to Supabase**: it only GETs and PUTs the
  signed URLs it is given and POSTs the callback.
- Schema changes are new migrations named `YYYYMMDDHHMMSS_<name>.sql`; never edit an applied one.
- Hosted deploys only via `npm run deploy-hosted --workspace scripts`; check
  `npm run usage-report --workspace scripts` after, and `docs/DEPLOYMENT.md` § Cost and growth first.
- Python: `uv venv --python 3.12` inside `tracker/`, never `python -m venv`, never global installs.
  MediaPipe has no 3.13 wheels, so `requires-python = ">=3.12,<3.13"`.
- One instrument: references and attempts are tracked by the same `tracker` code, same model files,
  same GPU class. Never compare a band built on one tracker version with an attempt from another
  without rebuilding the band.
- The uploaded attempt video is deleted once its tracks are stored.
- Gates before handing work over: `npm test --workspace pipeline` and
  `npm run check-state --workspace scripts`, plus the package suites a task touches.
- Travis commits and pushes. A task's last step lists the files and a suggested message; do not
  run `git commit` or `git push` unless he asks. Messages carry `Closes #N` when an issue exists.
- Real-clip assertions beat synthetic ones; every behaviour that can be checked on a real clip is.

## Review Focus

1. **iPhone rotation metadata.** Portrait clips are stored landscape with a rotation tag. Expected:
   tracks come back in display orientation, so `validity.ts` never rejects a portrait clip as
   sideways. Pinned in Task 2 (`test_rotated_video_is_tracked_in_display_orientation`).
2. **Variable frame rate and slow motion (120/240 fps).** Expected: `timestampMs` comes from each
   frame's presentation timestamp, never `frameIdx / fps`, so stills land on the measured frame.
   Pinned in Task 2 (`test_timestamps_follow_presentation_time_on_vfr_video`).
3. **The callback arrives twice, or after the attempt timed out.** Expected: a duplicate is a no-op;
   a late success still completes the attempt. Pinned in Task 9
   (`tracker callback is idempotent`, `a late callback revives a timed-out attempt`).
4. **The ball is out of frame or occluded around contact.** Expected: contact falls back to the
   existing `stroke_contact_v2` detector, never to a frame where the ball is merely nearest. Pinned
   in Task 10 (`ball_contact falls back when the ball is not seen near the racket`).
5. **A retried upload on a flaky connection.** Expected: the same attempt id and the same Storage
   object are reused, never a second `video_clips` row. Pinned in Task 12
   (`a retry after a failed upload reuses the attempt and overwrites the object`).

---

### Task 1: The `ClipTracks` contract

**Files:**
- Create: `pipeline/src/tracks.ts`, `pipeline/test/tracks.test.ts`
- Create: `pipeline/test/fixtures/tracks-contract-v1.json` (3 frames, one undetected, objects
  `ball` and `racket` with one `null` each; read by Python in Task 2 as well)
- Modify: `pipeline/src/index.ts` (export the new names)

**Interfaces:**
- Produces:
  ```ts
  export const TRACKS_FORMAT_VERSION = 1;
  export interface VideoMeta { width: number; height: number; fps: number; frameCount: number; durationMs: number }
  export interface ObjectObservation { box: [number, number, number, number]; center: [number, number]; confidence: number } // normalized image coords; box = x, y, w, h
  export type ObjectTrack = (ObjectObservation | null)[]; // index = frameIdx, length = video.frameCount
  export type ObjectTracks = Record<string, ObjectTrack>;  // keyed by the skill's tracking.objects[].name
  export interface ClipTracks { formatVersion: 1; trackerVersion: string; video: VideoMeta; body: FrameLandmarks[]; objects: ObjectTracks }
  export class TracksFormatError extends Error { constructor(public readonly path: string, message: string) }
  export function parseClipTracks(raw: unknown): ClipTracks;
  ```

- [ ] **Step 1: Write the failing tests** in `pipeline/test/tracks.test.ts`:
  `parses the shared v1 fixture` (body length 3, `objects.ball[1] === null`, `video.frameCount === 3`);
  `rejects an object track whose length is not frameCount` (throws `TracksFormatError` with
  `path === 'objects.ball'`); `rejects a box outside [0,1]` (`path === 'objects.racket[0].box'`);
  `rejects formatVersion 2`; `rejects non-contiguous body frameIdx` (the extractor README's rule:
  a gap reassigns every later frame).
- [ ] **Step 2:** `npm test --workspace pipeline -- tracks` → FAIL, module not found.
- [ ] **Step 3:** Implement `parseClipTracks` as a hand-written validator (no new dependency in
  `pipeline/`); error messages name the path.
- [ ] **Step 4:** `npm test --workspace pipeline` → all pass.
- [ ] **Step 5:** Hand to Travis: `pipeline/src/tracks.ts pipeline/src/index.ts pipeline/test/tracks.test.ts pipeline/test/fixtures/tracks-contract-v1.json`, message `feat(pipeline): ClipTracks contract for server tracking`.

### Task 2: `tracker/` workspace: video decoding and the body tracker

**Files:**
- Create: `tracker/pyproject.toml` (deps: `av`, `mediapipe`, `numpy`, `pydantic>=2`; dev: `pytest`),
  `tracker/README.md`, `tracker/src/tracker/__init__.py` (`TRACKER_VERSION = "1.0.0"`),
  `tracker/src/tracker/contract.py`, `tracker/src/tracker/video.py`,
  `tracker/src/tracker/body_mediapipe.py`, `tracker/src/tracker/cli.py`
- Create: `tracker/tests/test_contract.py`, `tracker/tests/test_video.py`, `tracker/tests/test_body.py`
- Modify: `scripts/fetchModel.ts` to also place the model at `tracker/models/pose_landmarker_full.task`
  (gitignored); `.gitignore`
- Port, then later delete (Task 13): the frame serialization in `extractor/extract_poses.py`

**Interfaces:**
- Consumes: the Task 1 fixture `pipeline/test/fixtures/tracks-contract-v1.json`.
- Produces:
  ```python
  class ClipTracks(BaseModel)            # contract.py, mirrors Task 1 field for field
  @dataclass class DecodedFrame: index: int; timestamp_ms: float; rgb: np.ndarray  # display orientation
  def probe(path: Path) -> VideoMeta     # video.py; width/height AFTER rotation
  def frames(path: Path) -> Iterator[DecodedFrame]
  def track_body(path: Path, model_path: Path) -> list[dict]   # body_mediapipe.py; FrameLandmarks dicts
  ```
  CLI: `uv run python -m tracker.cli track <video> --out <tracks.json.gz> [--object name=prompt ...]`.

- [ ] **Step 1: Write the failing tests.**
  - `test_contract_round_trips_the_shared_fixture`: load the Task 1 fixture into `ClipTracks`,
    dump with `by_alias`, compare equal as JSON.
  - `test_rotated_video_is_tracked_in_display_orientation`: write a 320x240 clip with PyAV and a
    `rotate=90` display matrix; `probe()` returns width 240, height 320; first `DecodedFrame.rgb.shape == (320, 240, 3)`.
  - `test_timestamps_follow_presentation_time_on_vfr_video`: write frames at pts 0, 33, 50, 100 ms;
    `[f.timestamp_ms for f in frames(p)] == [0, 33, 50, 100]`.
  - `test_blank_video_has_no_detections`: 15 grey frames → 15 dicts, all `detected: false`, no
    `image`/`world` keys (the extractor's existing rule).
  - `test_body_matches_extractor_on_a_real_clip` (marked `slow`): run on
    `scripts/reference-inbox` clip used by `pipeline/test/fixtures/real-clip-tennis-forehand-dimitrov-rep1.json`
    if present locally, else skip; per-landmark world distance median < 0.03 m against that fixture.
- [ ] **Step 2:** `cd tracker && uv venv --python 3.12 && uv pip install -e ".[dev]" && uv run pytest -m "not slow"` → FAIL.
- [ ] **Step 3:** Implement. Rotation: read the stream's display matrix side data and rotate each
  decoded frame. Timestamps: `frame.pts * frame.time_base * 1000`, rebased so the first is 0.
  Body: MediaPipe `PoseLandmarker` in `VIDEO` mode with the same options as
  `extractor/extract_poses.py` (`num_poses=1`), landmarks quantized to 4 decimals (the store
  quantizes too, and quantizing twice must be a no-op).
- [ ] **Step 4:** `uv run pytest` → pass (slow test passes or skips with a printed reason).
- [ ] **Step 5:** Hand to Travis: `tracker/ scripts/fetchModel.ts .gitignore`, message `feat(tracker): Python tracker workspace with video decoding and MediaPipe body tracking`.

### Task 3: Object trackers behind one interface

**Files:**
- Create: `tracker/src/tracker/objects/__init__.py` (registry), `objects/base.py`,
  `objects/sam3.py`, `objects/owlv2.py`, `objects/tracknet.py`
- Create: `tracker/tests/test_objects.py`
- Modify: `tracker/pyproject.toml` (optional extra `gpu`: `torch`, `transformers`, plus whatever SAM 3
  and TrackNet need, pinned)

**Interfaces:**
- Produces:
  ```python
  class ObjectTracker(Protocol):
      name: str            # registry key, e.g. "sam3"
      def track(self, frames: Sequence[DecodedFrame], prompt: str) -> list[ObjectObservation | None]
  def get_object_tracker(name: str) -> ObjectTracker            # KeyError lists known names
  TRACKER_FOR_KIND: dict[str, str]   # "default" and "ball" -> registry key; set by Task 5
  ```
  Each returned list has exactly `len(frames)` entries; coordinates normalized to the display frame.

- [ ] **Step 1: Write the failing tests** (CPU, with a fake model injected): `test_every_tracker_returns_one_entry_per_frame`;
  `test_low_confidence_detections_become_none` (below the tracker's own floor, `0.05`);
  `test_boxes_are_normalized_and_clamped`; `test_unknown_tracker_name_lists_known_ones`.
- [ ] **Step 2:** `uv run pytest tests/test_objects.py` → FAIL.
- [ ] **Step 3:** Implement the three adapters. `sam3`: text prompt on the first frame where it
  finds the concept, propagated through the clip. `owlv2`: per-frame open-vocabulary detection,
  highest-scoring box per frame (Apache 2.0 fallback if SAM 3's licence fails). `tracknet`: ball
  heatmap from three consecutive frames; ignores `prompt`. Model weights download at image build
  time, never at request time.
- [ ] **Step 4:** `uv run pytest -m "not gpu"` → pass. On a GPU machine, `uv run pytest -m gpu`
  runs each adapter once on a 2-second real forehand clip and asserts it returns without error.
- [ ] **Step 5:** Hand to Travis: `tracker/`, message `feat(tracker): object tracker adapters (SAM 3, OWLv2, TrackNet)`.

### Task 4: Hand-labelled frames and the accuracy report

**Files:**
- Create: `devtools/label-frames/index.html` (single file: load a clip, step to a frame, click the
  ball, racket head, hitting wrist, hitting elbow, or mark each "not visible"; saves JSON)
- Create: `tracker/eval/labels/` (the labelled set, committed), `tracker/src/tracker/eval.py`,
  `tracker/tests/test_eval.py`

**Interfaces:**
- Produces: label file shape `{"clip": str, "frameIdx": int, "points": {"ball"|"racketHead"|"wrist"|"elbow": [x, y] | null}}`
  in normalized display coordinates; `def score(tracks: ClipTracks, labels: list[Label]) -> Report`
  where `Report` has, per point kind, `within_tolerance_rate`, `coverage` and a precision curve over
  confidence thresholds.
  Tolerances: ball, 1.5 x the labelled ball's radius (labeller clicks the edge once per clip) or 6 px
  on a 1920-long-edge frame, whichever is larger; racket head, 15% of racket length; wrist and
  elbow, 4% of torso length (shoulder midpoint to hip midpoint).

- [ ] **Step 1: Write the failing tests:** `test_a_perfect_track_scores_one`; `test_a_point_just_outside_tolerance_misses`;
  `test_not_visible_labels_count_against_a_confident_detection`; `test_precision_curve_is_monotone_in_threshold`.
- [ ] **Step 2:** `uv run pytest tests/test_eval.py` → FAIL.
- [ ] **Step 3:** Implement `score` and the CLI `uv run python -m tracker.eval <tracks-dir> <labels-dir>`.
- [ ] **Step 4:** `uv run pytest` → pass.
- [ ] **Step 5: A person labels the set** (this is judgement, not code): 6 frames from each of the 15
  clips in `test_vids/forehand` and from 10 forehand reference clips, at least 20 of them from
  back-view clips, frames spread across lead-in, contact and finish. The executor builds the tool
  and the frame list; Travis or Richard clicks.
- [ ] **Step 6:** Hand to Travis: `devtools/label-frames/ tracker/eval/ tracker/src/tracker/eval.py tracker/tests/test_eval.py`, message `feat(tracker): frame labelling tool and tracking accuracy report`.

### Task 5: Pick the models (decision task)

**Files:**
- Create: `docs/decisions/0023-tracker-models.md`
- Modify: `tracker/src/tracker/objects/__init__.py` (`TRACKER_FOR_KIND`), `tracker/src/tracker/thresholds.py`
  (`DRAW_CONFIDENCE: dict[str, float]`, read by plan 3)

- [ ] **Step 1:** Run every candidate on every labelled clip on the GPU class Task 6 will deploy
  (`L4` to start): body via MediaPipe; ball via `sam3`, `owlv2`, `tracknet`; racket via `sam3`, `owlv2`.
- [ ] **Step 2:** `uv run python -m tracker.eval` for each; paste the table into ADR 0023 with the
  command that produced it.
- [ ] **Step 3:** Choose per kind by within-tolerance rate, then GPU seconds per clip second. Confirm
  SAM 3's licence permits this commercial use before choosing it; if unclear, it is not chosen.
  Set each `DRAW_CONFIDENCE` to the lowest threshold whose precision is at least 0.95 on the set.
- [ ] **Step 4:** If no candidate reaches 0.8 within-tolerance for the ball at contact frames, ADR
  0023 records it and contact keeps the fallback detector (Task 10 still ships; fine-tuning is the
  next iteration's work, per the spec).
- [ ] **Step 5:** Hand to Travis: the ADR and the two config files, message `docs(adr): 0023 tracker models chosen by measured accuracy`.

### Task 6: The Modal service

**Files:**
- Create: `tracker/src/tracker/track_clip.py`, `tracker/src/tracker/service.py`, `tracker/modal_app.py`
- Create: `tracker/tests/test_track_clip.py`, `tracker/tests/test_service.py`
- Modify: `scripts/deployHosted.ts` (adds `modal deploy tracker/modal_app.py` from the same clean
  worktree, after the Edge Functions), `docs/DEPLOYMENT.md` (Modal secrets and token)

**Interfaces:**
- Produces:
  ```python
  @dataclass class TrackRequest: clip_id: str; video_url: str; tracks_upload_url: str
      objects: list[ObjectSpec]          # ObjectSpec(name: str, prompt: str), from the skill file
      callback_url: str | None           # None for scripts, which poll Storage instead
  def track_clip(video: Path, objects: list[ObjectSpec]) -> ClipTracks
  def run_job(req: TrackRequest, http: HttpClient) -> None   # download, track, PUT gzip, POST callback
  ```
  HTTP: `POST <modal>/submit` with `Authorization: Bearer $TRACKER_SUBMIT_TOKEN`, body = `TrackRequest`
  as camelCase JSON → `202 {"callId": str}`. Callback: `POST callback_url` with header
  `x-tracker-secret: $TRACKER_CALLBACK_SECRET`, body `{"clipId", "status": "ok"|"error", "trackerVersion", "gpuSeconds", "error"?}`.
  Tracks object: `Content-Type: application/json`, `Content-Encoding: gzip`.

- [ ] **Step 1: Write the failing tests** with a fake `HttpClient` and fake trackers:
  `test_run_job_puts_tracks_then_calls_back_ok` (order: GET video, PUT tracks, POST callback);
  `test_run_job_reports_error_and_puts_nothing_when_decoding_fails`;
  `test_submit_rejects_a_missing_or_wrong_token` (401); `test_callback_is_skipped_when_no_url`.
- [ ] **Step 2:** `uv run pytest tests/test_track_clip.py tests/test_service.py` → FAIL.
- [ ] **Step 3:** Implement. `modal_app.py`: one image with the model weights baked in, GPU `L4`
  (or ADR 0023's choice), function timeout 900 s, `submit` as a Modal web endpoint that spawns `run_job`.
- [ ] **Step 4:** Tests pass; then `modal serve tracker/modal_app.py` and submit a real forehand clip
  from a presigned URL; observe the tracks object appear and the callback hit a local listener.
  Record GPU seconds for a 10-second clip in the hand-off note.
- [ ] **Step 5:** Hand to Travis: `tracker/ scripts/deployHosted.ts docs/DEPLOYMENT.md`, message `feat(tracker): Modal service with signed-URL I/O and callback`.

### Task 7: Skills declare what to track

**Files:**
- Modify: `pipeline/src/skill.ts` (`SkillDefinition.tracking`), `skill-registry/src/validate.ts`,
  `content/skills/tennis-forehand.json`, `content/skills/tennis-backhand-one-handed.json`
- Test: `skill-registry` suite

**Interfaces:**
- Produces: `tracking?: { objects: Array<{ name: string; prompt: string }> }` on `SkillDefinition`.
  Names are identifiers (`/^[a-z][a-zA-Z0-9]*$/`), unique per skill. Both tennis skills declare
  `{ "name": "ball", "prompt": "tennis ball" }` and `{ "name": "racket", "prompt": "tennis racket" }`.
  Basketball and golf declare none in this plan.

- [ ] **Step 1: Write the failing tests:** `accepts a skill with no tracking block`;
  `rejects duplicate object names`; `rejects an empty prompt`; `both tennis skills track ball and racket`.
- [ ] **Step 2:** `npm test --workspace skill-registry` → FAIL.
- [ ] **Step 3:** Implement types, validation and the two JSON edits.
- [ ] **Step 4:** `npm test --workspace skill-registry && npm test --workspace pipeline` → pass.
- [ ] **Step 5:** Hand to Travis, message `feat(skills): declare tracked objects per skill`.

### Task 8: Schema, storage paths and store methods

**Files:**
- Create: `supabase/migrations/20261112120000_server_tracking.sql`
- Modify: `supabase-client/src/paths.ts`, `supabase-client/src/SupabaseStore.ts`,
  `supabase-client/src/types.ts`; tests in the `supabase-client` suite

**Interfaces:**
- Migration: `video_clips.processing_status` check gains `'tracking'`; new
  `video_clips.tracking_started_at timestamptz null`; `pose_extractions.extraction_source` check
  gains `'gpu_server'`; new `pose_extractions.tracks_path text null`, `phase_seek_ms jsonb null`,
  `tracker_version text null`, `gpu_seconds real null`; private bucket `tracks`, read and write by
  service role only. Update `submit_extraction_and_enqueue` to accept and store the four new columns
  (a new function version, the old one dropped in the same migration).
- Produces: `TRACKS_BUCKET = 'tracks'`; `tracksPath(skill: SkillId, clipId: string): string` →
  `<skill>/<clipId>.tracks.json.gz`; store methods
  `startTracking(clipId: string): Promise<void>` (status `tracking`, stamps `tracking_started_at`),
  `downloadTracks(path: string): Promise<unknown>` (gunzip + JSON.parse).

- [ ] **Step 1: Write the failing tests:** `tracksPath is stable and skill-scoped`;
  `startTracking sets status and timestamp` (local Supabase); the existing RLS suite gains
  `a user cannot read another user's tracks object`.
- [ ] **Step 2:** Run the `supabase-client` suite → FAIL.
- [ ] **Step 3:** Write the migration and methods. Apply locally with `supabase db reset`.
- [ ] **Step 4:** Suite passes; `npm run audit-rls --workspace scripts` shows the new bucket private.
- [ ] **Step 5:** Hand to Travis, message `feat(db): tracking status, tracks bucket and extraction columns`.

### Task 9: API routes for upload, tracking and the callback

**Files:**
- Create: `api/src/attemptSubmission.ts`, `api/src/routes/attemptTracking.ts`, `api/src/trackerClient.ts`
- Modify: `api/src/routes/attempts.ts` (`submit-extraction` calls `analyzeAndPersistAttempt`;
  the attempt view applies the tracking timeout), `api/src/edgeHandler.ts` (the callback path skips
  user auth and checks the secret instead), `api/src/server.ts` (register routes)
- Test: `api/test/attemptTracking.test.ts`

**Interfaces:**
- Consumes: `parseClipTracks` (Task 1), `tracksPath`/`startTracking`/`downloadTracks` (Task 8),
  `SkillDefinition.tracking` (Task 7), the Modal HTTP contract (Task 6).
- Produces:
  ```ts
  analyzeAndPersistAttempt(input: { store; queue; clip: VideoClipRow; skill: SkillId; tracks: ClipTracks;
    extractionSource: 'ios_ondevice' | 'gpu_server'; tracksPath: string | null; hosted: boolean })
    : Promise<{ status: 'invalid'; validity } | { status: 'analyzing'; extraction: PoseExtractionSummary }>
  // routes
  POST /v1/attempts/:id/video-upload-url   -> { uploadUrl }          // signed upload to clip.storage_path, upsert
  POST /v1/attempts/:id/submit-video {skill} -> { status: 'tracking' | 'analyzing' | 'complete' | 'invalid' | 'error' }
  POST /v1/internal/tracker-callback        -> 204                   // secret-checked, idempotent
  GET  /v1/attempts/:id/phase-frames        -> { side, phases: Record<Phase, { frameIdx, seekMs, image: Landmark[] }> }
  ```
  Constants: `TRACKING_TIMEOUT_MS = 10 * 60_000`; signed video URL TTL 3600 s.
  `submit-extraction` wraps its landmarks as `ClipTracks` with `objects: {}` so both paths share one
  function until the old route is removed in Task 13.

- [ ] **Step 1: Write the failing tests** (fake store, fake tracker client):
  `submit-video starts tracking and sends the skill's objects`;
  `submit-video is a no-op while already tracking`;
  `tracker callback stores tracks, analyzes, enqueues coaching and deletes the video`;
  `tracker callback is idempotent` (second call → 204, one extraction row);
  `a late callback revives a timed-out attempt`;
  `tracker callback with a wrong secret is 401`;
  `an invalid clip from tracks is marked invalid with the pipeline's reason`;
  `the attempt view marks tracking older than ten minutes as error tracking_timed_out`;
  `phase-frames returns seekMs from phase_seek_ms without reading the landmarks column`
  (extend `egressGuards.test.ts` rather than duplicating it).
- [ ] **Step 2:** `npm test --workspace api` → FAIL.
- [ ] **Step 3:** Implement. Move the body of `submit-extraction` into `analyzeAndPersistAttempt`
  unchanged except for the new inputs; it now also computes `phase_seek_ms` with `stillSeekMs`.
- [ ] **Step 4:** `npm test --workspace api && npm test --workspace pipeline` → pass.
- [ ] **Step 5:** Hand to Travis, message `feat(api): upload, server tracking and tracker callback routes`.

### Task 10: Contact from the ball meeting the racket

**Files:**
- Modify: `pipeline/src/strategies.ts` (`StrategyArgs.objects`, new `ball_contact` strategy),
  `pipeline/src/renderable.ts`, `pipeline/src/analyzeAttempt.ts`,
  `pipeline/src/analyzeReferenceClip.ts` (thread an optional `objects?: ObjectTracks` through),
  `api/src/attemptSubmission.ts` (pass `tracks.objects` to `analyzeAttempt`; Task 9 shipped it
  without, since the parameter did not exist yet),
  `content/skills/tennis-forehand.json`, `content/skills/tennis-backhand-one-handed.json`
- Create: `pipeline/test/ballContact.test.ts`, `pipeline/test/fixtures/contact-ground-truth.json`,
  two committed tracks fixtures from Task 6 output (one front-view phone forehand, one back view)

**Interfaces:**
- Consumes: `ObjectTracks` (Task 1).
- Produces: `analyzeAttempt(frames, profile, laterality, skill?, options?: { objects?: ObjectTracks })`
  and the same optional `options` on `analyzeReferenceClip` and `deriveRenderableClip`.
  Strategy `ball_contact`, params: `ball: string`, `implement: string`, `minConfidence: number`
  (from ADR 0023, start at `0.5`), `searchFrom: Phase` (`backswingTop`), `fallback: string`
  (`stroke_contact_v2`; its own params are the phase's other params). It returns the first frame
  after `searchFrom` where the ball centre lies inside the implement box expanded by 25% of the
  box's diagonal, both confident; if none within the swing, the fallback's answer.

- [ ] **Step 1: Write the failing tests:**
  `ball_contact picks the frame the ball enters the racket box` (synthetic tracks);
  `ball_contact falls back when the ball is not seen near the racket`;
  `ball_contact ignores low-confidence observations`;
  `forehand contact matches the eye-checked frame on real clips` (every clip in
  `contact-ground-truth.json`, within ±1 frame; ground truth recorded by a person stepping through
  each clip, with the clip id and frame);
  `a back-view forehand gets a contact frame from the ball` (it was 37 frames early before).
- [ ] **Step 2:** `npm test --workspace pipeline -- ballContact` → FAIL.
- [ ] **Step 3:** Implement and switch both tennis skills' `contact` phase to `ball_contact`.
- [ ] **Step 4:** `npm test --workspace pipeline` → every existing test still passes.
- [ ] **Step 5:** Hand to Travis, message `feat(pipeline): tennis contact measured from ball and racket`.

### Task 11: Re-track every reference and rebuild every band

**Files:**
- Create: `scripts/trackReferences.ts` (+ `npm run track-references`), `scripts/trackReferences.test.ts`
- Modify: `scripts/reanalyzeReferences.ts` (reads `tracks_path` objects when present)

**Interfaces:**
- Consumes: Modal `submit` with `callbackUrl: null` (Task 6), `tracksPath` (Task 8), `analyzeReferenceClip`
  with objects (Task 10).
- Produces: `npm run track-references --workspace scripts -- <skill> [--apply]`: for each reference
  clip of the skill, mint URLs, submit, poll Storage until the tracks object exists (timeout 15 min
  per clip), write a new `pose_extractions` row (`extraction_source 'gpu_server'`). Without `--apply`
  it reports per-clip phase changes against the current rows and writes nothing.

- [ ] **Step 1: Write the failing test** with a fake store and tracker:
  `dry run writes nothing and reports phase moves`; `apply writes one gpu_server row per clip`;
  `a clip whose tracking fails is reported and skipped, not fatal`.
- [ ] **Step 2:** `npm test --workspace scripts -- trackReferences` → FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Against hosted, per skill: dry run → **a person reviews every phase move** (the
  drift gate exists because a moved phase moves the band) → `--apply` →
  `npm run rebuild-band --workspace scripts -- <skill>` → `npm run render-frames --workspace scripts`
  for the reference stills → `npm run verify-reference-stills --workspace scripts` → OK for all
  four skills → `npm run verify-reference-phases --workspace scripts -- --fail-on-drift` → 0.
  Record each band's before and after in SESSION-NOTES.
- [ ] **Step 5:** Hand to Travis, message `feat(scripts): re-track references on the GPU server`.

### Task 12: The app uploads the video instead of extracting

**Files:**
- Create: `app/lib/videoUpload.ts`, `app/lib/videoUpload.test.ts`
- Modify: `app/app/index.tsx` (`uploadAndProcess`), `app/lib/api.ts` (four new calls),
  `app/lib/skillDetection.ts` (classification frames from clip duration, not landmarks),
  `app/lib/attemptCheckpoint*` (checkpoint fields), `app/components/ProcessingBar.tsx` (stages)

**Interfaces:**
- Consumes: the Task 9 routes.
- Produces: `uploadAttemptVideo(attemptId: string, videoUri: string, onProgress: (f: number) => void): Promise<void>`
  (requests the signed URL, uploads with `expo-file-system` upload task, reports progress);
  `classificationSeekMs(durationMs: number): number[]` → 20/40/60/80% of the clip.
  New flow: decide skill (4 frames grabbed by `PoseExtractor.extractStills` at those times) →
  `createAttempt` → upload → `submit-video` → poll `GET /v1/attempts/:id` until not `tracking` →
  `GET phase-frames` → the existing still rendering and upload (pass 1, clean stills, replay index)
  with `seekMs` from the server. Stages shown: Uploading n%, Tracking your swing, then the existing
  results. Checkpoint keeps `attemptId`, `uploaded: boolean`, `submitted: boolean`.

- [ ] **Step 1: Write the failing tests:**
  `a retry after a failed upload reuses the attempt and overwrites the object`;
  `a retry after a successful upload skips straight to submit`;
  `an invalid result from tracking shows the pipeline's message`;
  `classificationSeekMs spreads four frames across the clip`;
  `stills are seeked at the server's seekMs`.
- [ ] **Step 2:** `npm test --workspace app` → FAIL.
- [ ] **Step 3:** Implement. The on-device `extractOnDevice` call is removed from this flow (its
  module code goes in Task 13).
- [ ] **Step 4:** `npm test --workspace app` passes; TypeScript clean. Then **on Travis's phone**
  (EAS development build, committed code only): record a forehand, see Uploading, Tracking, then
  results with stills on the right frames. Screenshot it for SESSION-NOTES.
- [ ] **Step 5:** Hand to Travis, message `feat(app): upload the full video for server tracking`.

### Task 13: Cutover, privacy, cost, clean-up

**Files:**
- Modify: `docs/PRIVACY.md` (the full video is uploaded, processed by Modal as a named processor,
  deleted once tracked; tracks kept like landmarks), `supabase-client/src/SupabaseStore.ts`
  (`deleteAllDataForUser` also deletes tracks objects and any not-yet-deleted video),
  `scripts/pruneStorage.ts` (orphaned tracks and attempt videos older than 1 day),
  `scripts/supabaseUsage.ts` (sum of `gpu_seconds` and estimated GPU cost for the period),
  `scripts/hostedAcceptance.ts` (new check: upload a committed 3-second clip, reach `complete`)
- Delete: `api` route `submit-extraction` (after one release where no app calls it), the landmarker
  code in `app/modules/pose-extractor` (keep frame grabbing and still rendering),
  `mac-reference-harness/`, `scripts/ingestReferencesIOS.ts`, `extractor/` (moved into `tracker/`)
- Modify docs: `docs/SYSTEM-MAP.md`, `docs/ARCHITECTURE.md`, `docs/AGENT-ONBOARDING.md`,
  `CLAUDE.md` (stack facts: tracking runs on a GPU server), `README.md`, `STATE.md`, `SESSION-NOTES.md`

- [ ] **Step 1: Write the failing tests:** `delete-my-data removes tracks objects`;
  `prune removes orphaned tracks and stale attempt videos`; `usage report includes GPU seconds`.
- [ ] **Step 2:** Run the `supabase-client` and `scripts` suites → FAIL.
- [ ] **Step 3:** Implement, then make the deletions; `rg "ingestReferencesIOS|mac-reference-harness|extract_poses"`
  returns only history docs.
- [ ] **Step 4:** Every suite passes; `npm run check-state --workspace scripts` passes;
  `npm run deploy-hosted --workspace scripts` → `npm run hosted-acceptance --workspace scripts` all
  pass including the new upload check → `npm run usage-report --workspace scripts` shows GPU cost per
  attempt. EAS build for the phone. `STATE.md` "Works today" gets each command with its output.
- [ ] **Step 5:** Hand to Travis, message `feat: cut over to server tracking; retire on-device extraction`.

---

## Self-review notes

- Spec coverage for this plan's slice: GPU server tracking (Tasks 2, 3, 6), skill-declared tracking
  (7), one instrument for references (11), video deleted after tracking (9, 13), privacy rewrite (13),
  contact as a measurement (10), tracking accuracy measured on a hand-labelled set with the drawing
  threshold derived from it (4, 5), all four skills moved together (11, 12, 13), cost measured not
  capped (6, 13). Whole-clip comparison, lead-in, back-view coaching, drawn marks and the fix screens
  are plans 2 and 3.
- Back-view clips are still refused by `validity.facingCamera` after this plan; plan 2 lifts that,
  because it needs view-independent measurement first. Task 10's back-view test only proves contact.

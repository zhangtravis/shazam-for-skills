# Handoff: make server tracking faster, and show its progress

**Written:** 2026-11-12, at the end of a long session, so the next one can start cold.
**Read first:** `STATE.md`, the newest `SESSION-NOTES.md` entry, then this file.

## What Travis asked for next

1. **Fix the speed of server tracking first.** A real phone forehand took about 2 minutes
   from upload to `complete` (attempt `2236e2d6`, 96.6 GPU seconds; tracking started
   05:16:22 UTC, complete 05:18:23 UTC). He called it "a long time".
2. **Add a progress bar to the "Tracking your swing" stage**, so he can see how far the
   video tracking has got. He asked for a bar showing real progress; the session
   recommended real progress reported by the tracker over an estimate, and he did not
   object. Treat **real progress** as the decision, and confirm with him if the design
   gets complicated.

He chose speed before the new results UI. On-device tracking (the phone's GPU and Neural
Engine) was discussed: possible, but it reverses ADR 0022. He chose to keep the server
for now. Make "can this model also run on a phone" a criterion when choosing models.

## What is true right now

- **Merged and deployed:** branch `worktree-server-tracking` was fast-forwarded into `main`
  (`997fe0e`, pushed) and deployed with `npm run deploy-hosted --workspace scripts --
  --apply`. The API, coach-worker and the Modal tracker (`tracker/modal_app.py`, app
  `skill-issue-tracker`, GPU **A10**, workspace `fusialabs`) are live.
- **Proven:** `hosted-tracking-acceptance` on `test_vids/forehand/IMG_1015.MOV` reaches
  `complete` (8/9 checks). Travis's own phone upload also completed.
- **Not pushed yet:** two local commits on `main`, `ced2484` (STATE/SESSION-NOTES deploy
  notes) and `e81ced6` (`npm run phone`). Ask Travis before pushing. He commits and pushes
  himself unless he asks otherwise.
- **The phone:** an EAS development build of the new upload flow is installed. From
  `app/`, `npm run phone` serves the JavaScript under the Mac's Bonjour name.
  - The phone enters `http://<LocalHostName>.local:8081` once, then picks it from
    "Recently opened".
  - Travis is renaming this Mac's local hostname from `Traviss-MacBook-Pro-2` to
    `Traviss-MacBook-Pro`. That needs his admin password. After it, restart
    `npm run phone`, and he re-enters the new URL once.
- **Blocked on Travis:** the Anthropic API key is invalid (hosted and `scripts/.env` have
  the same digest; the Claude API answers `invalid x-api-key`). All live coaching is the
  deterministic fallback until he replaces it in both places.
- **Modal budget:** US$30 gross per monthly cycle, a hard cap
  (`docs/DEPLOYMENT.md` § Modal budget). Usage this cycle at handoff: $0.44 metered,
  $0 billed. Check `modal billing summary` before any GPU run.

## Where the 2 minutes probably goes (hypotheses, NOT measured)

1. **Cold start, ~20-40 s:** the container boots and loads MediaPipe + OWLv2 weights.
2. **OWLv2 on every frame, twice:** `tracker/src/tracker/objects/owlv2.py` runs per frame at
   960 px, separately for "tennis ball" and "tennis racket". It is the likely bulk. It is
   also inaccurate for the ball: confident in only 2-10 of 52-78 frames on real clips.
3. **MediaPipe body on the CPU,** sequentially, and possibly a second full decode of the
   video. Check `track_clip.py`.
4. **Upload:** a 32 MB 4K clip. The app exports clips over 45 MB or above 1080p to 1080p;
   IMG_1015 was uploaded raw by the acceptance script.

Measured GPU seconds so far: forehand-a8749840ad 78 frames 51.0 s; IMG_1039 52 frames
65.3 s; IMG_1015 (4K) ~175 s wall; Travis's upload 96.6 s.

**Start by measuring:** add per-stage timing to the tracker (decode, body, each object,
upload) and return it in the report next to `gpuSeconds`. Then decide. Candidate fixes:
- query both objects in one OWLv2 pass;
- run object detection on a frame stride and interpolate;
- overlap body and object tracking;
- a smaller, ball-specific detector (TrackNet-family, or YOLOX / RT-DETR, Apache-licensed). This is also Task 5's job, and it should be judged on accuracy as well as speed;
- a short container keep-warm (`scaledown_window`) so back-to-back reps skip the cold start. Never `min_containers` / always-on: it would exceed the budget.

## Progress bar: the design the session recommended

- The tracker reports progress on the existing secured callback channel: same
  `x-tracker-secret`, a new event type or a separate internal route. It sends
  `{clipId, stage, done, total}` at stage boundaries and every N frames.
- The API stores it on the attempt, as an additive migration (e.g. a
  `video_clips.tracking_progress` jsonb column). The attempt view (`GET /v1/attempts/:id`)
  returns it.
- The app's `ProcessingBar` shows "Starting the GPU…" until the first report, then a
  determinate "Tracking your swing n%".
- **Rules that apply:**
  - the tracker never touches Supabase;
  - every Supabase call goes through `SupabaseStore`;
  - storage paths go through `paths.ts`;
  - migrations stay backward compatible with the deployed API;
  - deploy only via `deploy-hosted`;
  - a new native-free JS change reaches the phone on reload. A native change needs an EAS build.
- Lesson from the last results redesign: show Travis the thinnest version on his phone
  before polishing.

## The bigger picture (do not lose this)

- **Design:** `docs/superpowers/specs/2026-11-11-whole-video-coaching-design.md`.
  **Plan 1** (server tracking): `docs/superpowers/plans/2026-11-11-server-tracking.md`.
- **Plans 2 and 3 are NOT written or built.** That is whole-clip comparison, and the new
  results UI from the approved mockup `docs/design/fix-flow/index.html`. Travis expected
  the new results UI after this deploy. Tell him plainly which user-visible parts a build
  contains before he tests it.
  - The session proposed reordering: build Plan 3's screens on today's key-frame metrics
    first, then Plan 2 underneath.
- **Plan 1 tasks still open:**
  - Task 4/5: a person labels ~150 frames (`devtools/label-frames`), then the
    ball/racket model is chosen. Before Task 5 runs, a racket labelled "not visible"
    at both ends must count against a confident detection.
  - Task 11 live run: `npm run track-references --workspace scripts -- <skill>`
    previews the GPU cost. Adding `--confirm-spend` tracks once, writes no rows, and
    prints a runId and a review report. A person reviews every phase move. Then
    `-- <skill> --apply --run <runId>` writes exactly the reviewed tracks with no GPU
    (exit 2 means written but bands not ready). Then `rebuild-band` and `render-frames`.
    The script's usage text is authoritative.
  - Task 13: the privacy policy rewrite; prune of tracks/run folders, checking
    references; usage report GPU seconds; retiring on-device extraction once cutover is
    proven.
- **The controller's ledger** for Plan 1 has every ruling (R1-R32) and the deferred
  minors:
  `.claude/worktrees/server-tracking/.superpowers/sdd/2026-11-11-server-tracking/progress.md`.
  It is in the worktree, which still exists, on branch `worktree-server-tracking` (now
  equal to main plus nothing).
- **Coordination:** Travis's Codex session also wrote in that worktree during this work.
  Before starting, check `git status` for edits you did not make, and ask Travis whether
  Codex is idle.

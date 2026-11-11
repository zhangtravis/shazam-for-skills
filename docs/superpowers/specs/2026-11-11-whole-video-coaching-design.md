# Whole-video coaching: server tracking, whole-clip comparison, coaching drawn on the frame

**Date:** 2026-11-11
**Status:** Approved by Travis 2026-11-11 ("looks good"), after a brainstorm the same day.
**Decisions replaced (Travis, 2026-11-11):** ADR 0015 (on-device extraction), ADR 0014's "the
video never leaves the phone" follow-up, ADR 0018 (on-device overlay rendering), all by
[ADR 0022](../../decisions/0022-gpu-server-tracking.md), Accepted.
**Mockup:** [`docs/design/fix-flow/index.html`](../../design/fix-flow/index.html) (open in a
browser at phone width). Travis reviewed it on 2026-11-11: "this looks good".

## Why

The app compares a user's attempt with a reference at a few key frames. Three things keep
going wrong, and each one is visible in this repo's own history:

1. **The key frames are sometimes the wrong frames.** Tennis `contact` was a guess from wrist
   height and fired 4-6 frames early on real clips (`STATE.md`, 2026-09-17). In the stills the
   current results UI was designed with (`docs/design/results-ui/real-frames/`), the "contact"
   frame shows Travis's racket still behind him and the ball in front, and the pro's "contact"
   frame shows the ball already gone. When the key frame is wrong, every metric, still and
   sentence about that moment is wrong with it.
2. **Body joints alone cannot see enough.** Contact is defined by the ball meeting the racket,
   and neither is tracked. Volleyball was withdrawn from v1 because arm rotation is invisible to
   body landmarks. Clips filmed from behind are refused (`filmed_from_behind`) because the body
   hides the racket arm.
3. **The coaching is vague and confusing.** Travis's words: the app "wasn't specific enough with
   the advice and it was confusing". He wants the problem drawn on his own frame, "highlighting
   and pointing out certain things and then more detail below".

The goal behind all three, in Travis's words: "the most accurate / best coaching platform for any
skill". This design is one step toward it.

## Goals

- **Track everything relevant through the whole video**, not body joints at a few frames: body
  (including hands), the ball, the implement (racket, club, bat), and scene context where it
  matters for coaching. Travis: "the model should be tracking any relevant information to better
  give coaching advice throughout the whole video". Each skill declares what it needs tracked.
- **Compare the whole clip against the reference**, frame by frame, including the lead-in before
  the main motion. Travis: the full video catches "anything that isn't caught by the frames",
  and "the approach also matters". The lead-in "may vary depending on the skill, so don't overfit
  to tennis".
- **Accept clips filmed from behind.** Travis: "we should allow for filmed from behind". Never
  refuse a clip for its camera angle. Coach what is visible; say plainly what is not.
- **Results as a few ranked fixes, each drawn on the user's own frame**, as in the mockup. Travis:
  "step by step a few key things wrong with my form, with some deeper description but make it
  clear and then also visual demonstration (like video) of drills".
- **Run tracking on a GPU server, on the full video.** Travis chose this on 2026-11-11 over keeping
  extraction on the phone.

## Non-goals for this iteration (parked, Travis's call)

- **AI-generated drill videos.** Research is done (below) and the direction is chosen, but
  building it waits for the next iteration.
- **Grading the coaching against a real coach.** Travis agreed the real test is "does the app say
  what a good coach would say watching the same clip", then parked it: "for now pro range is good
  enough". A fault in this iteration means a measurement outside the pro band, as today.

## Anti-goals (a failure even if everything runs)

- **Confidently wrong coaching.** A mark drawn on the wrong spot, or a fault named when tracking
  was unsure. When unsure, say less. (Seen already: the stored elbow landmark on the Alcaraz
  contact frame sits about 30 px below his real elbow, so a line drawn from it lands on empty
  court.)
- **Refusing a clip because of its camera angle.**
- **A design that only works for tennis.** Every tennis-specific idea must have a skill-generic
  form declared in `content/skills/<id>.json`.
- **The ghost skeleton overlay or per-phase buttons.** Both were built and rejected on Travis's
  phone (`docs/decisions/0020-ghost-skeleton-results.md` on branch
  `worktree-results-feedback-redesign`).
- **Two measuring instruments.** References and attempts must be measured by the same tracker
  code on the same hardware class. ADR 0012 measured browser-vs-Python extraction disagreeing by
  more than a full band width, and flipping `side` on one clip.

## Constraints (from the repo, unchanged by this design)

- `pipeline/` stays pure: no filesystem, network or Node-only imports. Trackers produce data;
  `pipeline/` reads it and never knows which model produced it.
- All storage paths go through `supabase-client/src/paths.ts`; all Supabase access goes through
  `SupabaseStore` / `QueueStore`. **The Python tracker therefore never talks to Supabase.** The
  TypeScript side hands it a signed download URL and stores what it returns.
- Schema changes are new numbered migrations; never edit an applied one.
- Deploy only with `npm run deploy-hosted --workspace scripts`; read `docs/DEPLOYMENT.md`
  § Cost and growth before adding anything that serves images or writes Storage.
- Accounts stay anonymous; `app/` talks only to `api/`.
- `claude-sonnet-5` rejects a non-default `temperature`; grounding comes from strict tool schemas
  and forced `tool_choice`.
- **Numbers and geometry are computed, never asked of the model.** Existing practice: severity
  comes from the diff, and which metric a coaching line names is computed (`coach/src/bandFit.ts`).
  This design extends that rule to everything drawn on a frame.

## Decided

### 1. Tracking runs on a GPU server, over the full video (Travis)

- The phone records and uploads the full clip. `app/modules/pose-extractor` stops extracting; it
  keeps capture and any frame grabbing the phone still needs (for example clip classification).
- A GPU worker runs the skill's trackers over every frame and returns **tracks**: per frame, per
  tracked thing, positions with a confidence. Body tracks keep 2D image positions (to draw on the
  frame) and 3D positions (to measure, view-independently).
- Reference clips go through exactly the same worker. `mac-reference-harness/` and
  `scripts/ingestReferencesIOS.ts` retire; every reference is re-tracked and every band rebuilt.
- The uploaded video is deleted once tracking and stills are done (the principle of ADR 0014,
  kept). Tracks and stills stay. *Claude's call; Travis did not object.*
- The privacy policy (`docs/PRIVACY.md`) is rewritten: the full video now leaves the phone, and
  the GPU host is a new processor that must be named.

### 2. Each skill declares what to track

A skill file gains a tracker list: which body model, and which objects by name ("tennis ball",
"tennis racket"). The pipeline's signals and metrics may reference any tracked thing, not only
body landmarks. **Contact becomes a measurement** (ball meets implement) wherever a skill has a
ball, instead of an inference from wrist height.

### 3. The whole clip is compared, not a few frames

- The attempt is aligned to the reference across every frame (dynamic time warping already exists
  in `pipeline/src/dtw.ts`; `docs/PIPELINE.md` §9 records that it aligns across camera angles on
  world-space features). This promotes alignment from "optional enhancement" to the backbone.
- **Phases become labels on the timeline.** They are marked on reference clips and carried onto
  the attempt by the alignment. Coaching still says "at contact".
- **Metrics can be about time, not only about one frame:** a value at a phase (as today), a peak
  over a window, or the timing between two events (racket arrival vs. ball arrival).
- **The lead-in is part of the comparison.** Each skill declares where its lead-in ends and which
  lead-in qualities matter (footwork timing, being set before the swing). The lead-in is judged
  on those qualities, not frame-by-frame matching, because no two run-ups to a ball are alike.
  `docs/PIPELINE.md` §9.4 records why: alignment is unreliable on long low-movement stretches.
- **Clips from behind are accepted.** Metrics that cannot be seen from the clip's angle are
  omitted and the results say so (golf's `measurableWhen` is the existing small version of this).

### 4. A fault is a measurement outside the pro band (Travis: "pro range is good enough")

Bands are built as today (`reference-bands`, ADR 0011's floor), from re-tracked references.

### 5. The results experience is the mockup (Travis approved it)

`docs/design/fix-flow/index.html`. In words:

- **Overview:** the user's frame with numbered spots, a whole-clip timeline with each fix marked
  (lead-in included), up to three fixes ranked, and one thing already done well.
- **One screen per fix:** the fix drawn on the user's own frame (theirs solid yellow, target
  dashed green), a You/Pro toggle showing the reference at the aligned moment, a replay that
  plays the clip and pushes in on the moment, where in the clip it happened, a one-line cue, why
  it matters, the user's number against the pro range, and a drill with a demo video.
- **The lead-in fix** shows a timing comparison of the user's lead-in against the pro's.
- **Ends with picking one fix to focus on for the next rep.** *Claude's call.*
- No ghost skeleton, no per-phase buttons. Navigation is by fix, not by phase.

### 6. What gets drawn is computed; the model writes the words

- Each metric in the skill file declares how it is drawn: an angle arc between three tracked
  points, a zone around a tracked point, an arrow from the user's position toward the target,
  a timing lane. The pipeline turns the declaration plus the tracks into concrete marks.
- **The green target** comes from the aligned reference frame, expressed relative to the user's
  own body (for example, a target elbow angle drawn from the user's shoulder), never a whole pro
  skeleton pasted over the user.
- **A mark is drawn only when every tracked point it needs is above a confidence threshold.**
  Below it, the fix still appears in text, without the drawing.
- Claude (`generateFeedback`) picks the wording: title, one-line cue, why it matters. It may
  not invent coordinates, numbers or severity. `CoachOutput` gains a fix-shaped structure; the
  per-phase shape is retired for new attempts (old rows must still render, as `feedback?` does
  today).

### 7. Up to three fixes, ranked (*Claude's call*; Travis: "no preference")

Rank by how far outside the band each metric is, relative to the band's width, weighted by an
impact weight the skill file declares per metric. A clean rep shows zero fixes and what to keep
doing (the existing `keepDoing` / `workOnNext` idea).

### 8. Drill demos

Drills keep their text (`drillCatalog`). A drill may also carry a demo video, uploaded once at
authoring time as a static asset; the drill card shows it when present and the text card when
not. Generating those videos is the parked next iteration.

## First iteration: what ships, in what order (*Claude's call* on order)

1. **Server tracking.** The GPU worker, the upload path, re-tracking every reference, rebuilding
   every band. All four live skills (basketball free throw, golf iron swing, tennis forehand,
   one-handed backhand) move to server tracking together, so there is never a second instrument.
   Ball and racket tracking land on tennis forehand first.
2. **Whole-clip comparison**, lead-in included, proven on tennis forehand.
3. **Drawn coaching:** computed marks, the new `CoachOutput`, the results screens from the mockup.

**Tennis forehand first** (*Claude's call*): it has the most data, 27 pro clips and Travis's 15
phone forehands in `test_vids/forehand`. The other three skills are the check that nothing is
tennis-only: they must run through the new path with skill-file changes only.

## How we will know it works (this iteration)

Every item needs the command and its observed output, per `CLAUDE.md`.

- **One instrument:** every reference re-tracked on the server; bands rebuilt;
  `verify-reference-phases --fail-on-drift` reports drift against the *new* phases, reviewed by a
  person, then 0.
- **Tracking accuracy is measured, not assumed:** a small hand-labelled frame set (ball, racket
  head, hitting wrist and elbow, on frames from the 15 phone forehands and the front-view pro
  clips, including back-view clips). Report the fraction within a pixel tolerance. The confidence
  threshold for drawing a mark is set from this set.
- **Contact lands on contact:** on clips where the ball is visible, the contact frame is the
  frame the ball meets the racket, checked by eye on every forehand reference and phone clip.
- **Back-view clips are accepted** and produce coaching, with unmeasurable metrics named as such.
- **No skill-specific pipeline code for the other three skills.**
- **Travis sees it on his own phone** before the polished build (memory: a fully built results
  redesign was rejected only after he used it on his phone; show the thinnest slice first).
- `npm test --workspace pipeline` and `npm run check-state --workspace scripts` pass; new
  behaviour gets real-clip assertions, not only synthetic ones.

## Settled in review (*Claude's calls*, open to override)

- **Every live skill gets the new fix screens**, not only tennis forehand. Skills without ball or
  implement tracking get body-only marks.
- **Old attempts keep rendering as they do today.** Rows with the per-phase `CoachOutput` and no
  tracks show the existing card; only attempts processed by the new path get fix screens.
- **Replay plays the local video** when the attempt was recorded on this phone (as today, see
  `docs/superpowers/specs/2026-09-19-results-feedback-redesign-design.md`); elsewhere it falls back
  to stills, because the server deletes the upload.
- **Speed is measured, not gated.** Soft target: results within about two minutes of upload for a
  10-second clip. Accuracy wins any trade-off against speed.
- **GPU cost is measured, not capped** this iteration. The spend limits `STATE.md` already requires
  before a TestFlight link is shared widely still apply.
- **People are needed for two jobs:** hand-labelling the tracking-accuracy frame set, and confirming
  phase labels on reference clips. The builder plans tooling for both; a person does the judging
  (`docs/GENERATING-REFERENCE-CLIPS.md` already says curation calls are a person's).
- **Out of scope:** bringing back volleyball spike (3D body tracking may fix why it was withdrawn,
  so it is the first candidate afterwards), Android, Apple/Google sign-in.
- **`main` stays releasable.** Work lands on `main` (ADR 0008), but hosted deploys and EAS builds
  are manual, so production moves to the new path only at an explicit cutover deploy. Until then
  every gate in `CLAUDE.md` must pass on `main`.

## Left to the builder

- **Which models.** Candidates found on 2026-11-11, none tested here:
  - Objects named in text, tracked through video: Meta SAM 3. **Its licence is the custom "SAM
    License"; confirm commercial use before depending on it.**
  - Fast small balls: TrackNet family (TrackNetV4); racket keypoints: the RacketVision benchmark
    (AAAI 2026). Training a small detector is expected only where nothing off the shelf works.
  - 3D body over video: GVHMR is the established baseline; OnlineHMR (CVPR 2026) and AnyLift
    (2026) are newer. Whole-body 2D keypoints including hands are also needed for drawing.
  - Choose by measured accuracy on the hand-labelled set above, then speed.
- **Which GPU host** (Modal, Runpod and Baseten were compared on 2026-11-11; per-second billing
  and Python-first suit short, bursty jobs). Measure cost per attempt and add it to
  `npm run usage-report --workspace scripts`.
- **How the worker is triggered and returns tracks** (queue, callback route, or a worker that
  awaits it), within the rule that only TypeScript touches Supabase.
- **Track storage format and size.** Landmarks were cut 3x by quantizing (STATE.md, 2026-09-15);
  tracks across every frame at high frame rate are far bigger. Respect `egressGuards.test.ts`.
- **Capture settings:** resolution and frame rate per skill. A 100 km/h ball moves about 0.93 m
  between frames at 30 fps and about 23 cm at 120 fps; how much resolution a tracker needs should
  be measured, not guessed.
- **How references get phase labels:** the existing detectors (`stroke.ts`, `swing.ts`, `shot.ts`)
  as a first pass, confirmed by a person, is the obvious start.
- **Where the clip classification ("which sport?") runs** now that the server has the video.
- **Old app builds in the field:** the existing `findUnsupportedSkillFeatures` / "Update the app"
  mechanism is the place to handle them.

## Next iteration (parked)

- **AI-generated drill videos.** Direction: motion transfer from one real performance per drill
  onto one consistent coach character. Kling 3.0 Motion Control first (official API about
  $0.13-$0.17 per second of output; the free plan forbids commercial use), Wan-Animate-2 as the
  open-weights alternative (Apache 2.0). Not text-to-video: it cannot control technique and fast
  swings come out wrong. Every generated video is checked by running it through our own tracker
  and aligning it to the source clip with `pipeline/src/dtw.ts`, then signed off by a person.
  Driving footage must be ours or licensed.
- **Grading coaching against a real coach** on a labelled clip set.

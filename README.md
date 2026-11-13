# shazam-for-skills

**Cloud usage:** all agents must follow the [Modal budget policy](docs/DEPLOYMENT.md#modal-budget--required-for-every-agent) before running or deploying the tracker.

Record a video of someone attempting a physical skill; a pose model tracks
their joints, and the pipeline compares the measured form against a
gold-standard reference, frame by frame.

**Current scope: pipeline, coaching, data layer, a real application programming interface (API)/worker pair, and
an Expo app with full-screen camera capture and a film room.**
See `docs/ARCHITECTURE.md` for what's here
and `docs/decisions/0010-api-workers-interim-scope.md` for exactly what's
real vs. a named interim stand-in.

The app keeps its existing capture, analysis and coaching flow with clearer
navigation, responsive layouts and larger frame comparisons. The first page opens
with an edge-to-edge camera, a large centered shutter, Library and Flip controls,
and quick access to skill selection and Sessions. Framing tips are available on
demand through the question-mark button. Recorded and library-picked clips stay
in the full-screen camera layout through preview, analysis, upload and retry.
Retake and Upload & process replace the capture controls. See the
[app README](app/README.md) for the isolated UI demo and verification steps.
Status-bar styling uses Expo's component to stay compatible with installed iOS
development builds; the camera status-bar assertion fix takes effect on reload.

Tennis contact detection now accepts optional image-space ball and racket tracks
through `analyzeAttempt`, `analyzeReferenceClip`, and `deriveRenderableClip`.
Both tennis definitions use `ball_contact`: the first confident ball centre
inside the racket box expanded by 25% of its diagonal, strictly after backswing
top and strictly before the pose detector's swing finish. Both observations must meet
0.5 confidence. Missing, weak or non-intersecting tracks preserve the exact
`stroke_contact_v2` result. The API forwards tracker objects to this analysis.
Synthetic tests and existing real body fixtures verify behavior and compatibility;
real tracker contact accuracy (including the back view) awaits GPU tracks and
person-checked contact frames. Back-view attempt validity gates still apply.

Task 12 implements the app-side server-tracking flow locally, including video
preparation, signed upload, retry checkpoints, server-timed stills and replay.
Missing uploaded local files return to capture with a recovery instruction and
a fresh-attempt checkpoint. The native bridge requires a new development build. Deployment awaits rebuilt
reference bands and phone proof. See [app setup and verification](app/README.md#server-tracking-capture-flow).

**Next, designed but not built: whole-video coaching.** Tracking moves to a GPU
server that reads the full video (body, plus ball and racket for tennis), the
attempt is compared with the reference across the whole clip including the
lead-in, and each fix is drawn on the athlete's own frame. Design:
`docs/superpowers/specs/2026-11-11-whole-video-coaching-design.md`; decision:
`docs/decisions/0022-gpu-server-tracking.md` (replaces on-device extraction);
first build plan: `docs/superpowers/plans/2026-11-11-server-tracking.md`; mockup:
`docs/design/fix-flow/index.html`. Until that lands, everything below describes
the running system.

The server-tracking API routes are implemented locally and have not been deployed.
`POST /v1/attempts/:id/video-upload-url` signs an upsert upload while the attempt is
pending; `submit-video` starts tracking; the secret-protected tracker callback reads
validated tracks, persists analysis and queues coaching atomically in hosted mode.
Polling marks tracking older than ten minutes as `tracking_timed_out`; a late successful
callback can still recover it. `GET /v1/attempts/:id/phase-frames` returns persisted seek
times and only the phase images' landmarks. The legacy `submit-extraction` route remains.
Set `TRACKER_SUBMIT_URL`, `TRACKER_SUBMIT_TOKEN`, `TRACKER_CALLBACK_SECRET` and
`API_PUBLIC_URL` in the API environment; missing tracking configuration leaves existing
routes available and makes new tracking submissions return 503. The callback uses
`x-tracker-secret`, independently of user sessions and the tracker submission token.
Failed attempts require a new attempt to start another tracking job: callbacks carry
no job identifier, so an old callback cannot safely be distinguished from a retry.
After an ambiguous submission response, poll the existing attempt first. Previously
minted upload URLs retain their Storage expiry even after tracking begins.

**The results card now explains each phase instead of only diffing numbers.**
Every phase gets a severity verdict (good / minor / major, computed from the
diff, never trusted from the model) and, when flagged, up to three labelled
beats - WHAT HAPPENED, WHY IT MATTERS, WHAT TO FEEL. The mechanism claim in
WHY IT MATTERS is grounded in `whyItMatters`, a line authored per metric in
`content/skills/*.json` and required by `validateSkill` - the model may only
combine and rephrase those lines for a phase's flagged metrics, never assert a
mechanism they don't contain. The flaw callout on the athlete's still is
coloured by severity and mirrored onto the reference still via a new
`GET /v1/skills/:id/reference-frames` route, which the client draws as a ring
over the shared, pre-rendered reference still rather than re-rasterizing it (see
`docs/PIPELINE.md` §11). Stills stack instead of splitting the card on phone
widths. Design: `docs/superpowers/specs/2026-09-10-per-phase-coaching-design.md`.
This shipped on branch `per-phase-coaching`; see `STATE.md` for what is and
isn't verified, and whether it has reached the hosted backend yet.

### Real phone footage is measured the way the reference is

Travis's 15 phone forehands (iPhone, 4K portrait, 30 frames per second (fps)) were run through
the production iOS extractor and checked frame by frame against the video. Four changes came
out of it, all in `pipeline/`:

- **"Filmed from behind" is judged over the stroke, not the whole clip.** A front-view stroke
  followed by the player walking away was refused (`motionFrames`, `validity.ts`). The same
  rule let a front-view Djokovic reference clip into the forehand band.
- **"Across the body" is measured against the shoulder line at the bottom of the swing.** A
  forehand moves the wrist across mostly by turning the trunk, and a shoulder line that turns
  with the arm cancelled that out. One real stroke was refused because of it (`stroke.ts`
  `MIN_ACROSS_BODY`, two new world signals).
- **One-frame MediaPipe glitches are dropped** before anything reads the pose. Six of 23 phone
  clips had a frame where the skeleton folds into a line for one frame (`poseGlitches.ts`).
- **Metrics compare like with like.** Tennis elbow angles are read as the median over the phase
  frame ±1/30 s (`sampleRadiusSeconds`), since motion blur swings a single frame by 30-45°.
  `followThroughHeight` is now world-space (`wristHeightAboveHipsWorld`); the image version
  depended on camera height, which is exactly how broadcast and phone footage differ.

Measured, not assumed: the MediaPipe `heavy` model had ~15% less landmark jitter but made
no better decisions on the same 15 clips, and it takes about 3x as long on a phone. The app stays
on `full`. The phone's one-handed backhand clips turned out to be two-handed backhands, which
no skill covers yet. **Reference metrics and bands must be re-analysed and rebuilt when this
deploys** (see `STATE.md`).

### The results page leads with the next rep

The results card used to be a phase-by-phase report: correct, but it gave an
athlete between reps four sections to read and no single thing to do. It now
opens with one fix (`NextRepCard`) and a button to go record the next rep, and
Sessions shows a per-metric progress strip across your reps with a practice
streak. Details in [`app/README.md`](app/README.md) § UI structure.

Three things behind it were wrong, not just unhelpful, and are fixed:

- **The two stills could not be compared.** A baseline phone clip puts the
  athlete at a fifth of a portrait frame; the reference is landscape broadcast
  footage. Both are now cropped around the body at one shared scale
  (`app/lib/bodyFrame.ts`), using the athlete's own key-frame landmarks from
  the new `GET /v1/attempts/:id/frames`.
- **The coaching could point the wrong way.** A metric's `whyItMatters` often
  describes one side only ("an elbow still bent at contact..."). An athlete
  whose arm was *straighter* than the range was handed that text and told to
  straighten further. Metrics can now declare `directions` - a body-terms
  label and mechanism for each side - and the coach receives only the side the
  athlete is on (`side_of_range`, `side_meaning`), plus each phase's severity
  so a 1-degree miss is framed as small. `directions` is stripped from the
  served analysis `definition`, because installed apps refuse metric keys
  their pipeline predates (`findUnsupportedSkillFeatures`).
- **Drills were picked by prose.** The model never saw what a drill fixes, so
  a too-high finish got an elbow drill. Drills can declare a `side`, the model
  now sees `fixes`, and `coach` drops any pick that does not target a metric
  missed on the side it corrects (`drillTargetsMiss`), on the Claude path and
  the fallback alike.

### The results page now leads with a replay and a ghost skeleton

**Not merged, not deployed** - built on branch `worktree-results-feedback-redesign`
in a git worktree. See `STATE.md` for exactly what is and isn't verified.

Even with the next-rep card above, a completed attempt still opened onto a
phase-by-phase wall of text - four headlines, up to three labelled beats
each, metric rows. `docs/superpowers/specs/2026-09-19-results-feedback-redesign-design.md`
cut that to what an athlete standing there, about to swing again, actually
needs in about five seconds: one picture and one short line. The full
breakdown didn't go away, it moved behind a tap.

The page now opens with `ReplayHero`: the athlete's own clip, muted,
autoplaying once. It slows and freezes approaching the coach's flagged
phase, and the reference skeleton fades in as a ghost drawn over the
athlete's own body - scaled to their torso, anchored at the mid-hip,
mirrored when the reference is the opposite side (`pipeline/src/ghost.ts`'s
`ghostPose`, pure coordinate math, no rotation fitting so a real difference
in torso lean stays visible instead of being warped away). One cue of eight
words or fewer sits under the freeze frame (`PhaseFeedback.cue`, new on the
coach output, enforced in code rather than by sampling because
`claude-sonnet-5` rejects a non-default `temperature`). Phase chips under
the video jump to any phase's freeze frame, coloured by severity. Below
that: the trend line and "Record your next rep" (today's trimmed
`NextRepCard`), then a single "See full breakdown" toggle that reveals the
phase-by-phase beats, metric numbers, "Coach's take" and "Since last
session" - all previously always-visible, now all behind one tap.

When the athlete's own clip isn't on the device - any history attempt, a
reinstall, a failed video load - the hero falls back to a still flipbook:
the same four framed key-frame stills with the ghost drawn on each, same
chips, same freeze-per-phase feel, just no motion. This is the common case,
not an edge case: only the just-recorded attempt ever has local video
(`docs/decisions/0014-attempt-videos-live-on-device-not-in-the-cloud.md`).

Why a ghost over the athlete's own clip instead of a synced side-by-side
reference video - the more obvious "video" design - and what shipped
differently from the spec's original plan (a null ghost currently shows no
ghost at all, not the reference ring pair the spec described) is recorded
in `docs/decisions/0020-ghost-skeleton-results.md`.

### Every tennis phase is measured now, except one

`backswingTop` and `finish` used to render "Not measured for this skill yet": both
tennis skills declared metrics only at `ready` and `contact`, so the other two
phases got a still and nothing else. Three new metrics close that, all built on
frame signals the skills already computed for phase detection - no new pipeline
measurement code:

| skill | phase | metric | live band |
|---|---|---|---|
| forehand | `backswingTop` | `elbowAngleAtTop` | 129.5-180.0° |
| forehand | `finish` | `followThroughHeight` | 1.07-1.47 torso lengths |
| one-handed backhand | `finish` | `elbowAngleAtFinish` | 146.5-178.5° |

Every tolerance was set from measured spread across the reference clips, then
checked leave-one-out by `pipeline/test/tennisBandCoverage.test.ts` - build the
band from every clip but one and the held-out professional must still score in
band. The first pass failed that check (it flagged Nadal's follow-through), which
is exactly what the check is for.

**The backhand's `backswingTop` is deliberately still unmeasured.** Three
reference clips read 148-157° at the top of the takeback and a fourth (Thiem)
reads 109°. Holding all four needs a ±45° band, which after the 180° anatomical
clamp spans nearly every elbow a person can produce - a metric that cannot flag
anything. Rendering the frames showed the detection is right and the 109° is
real, so the open question is whether that is style variation or depth noise on
an arm crossing the torso; more one-handed clips filmed from an angle where the
takeback is not occluded would settle it (`#46`).

### A clean phase is not a phase with nothing to say

"In band" used to be binary, so a rep sitting on the edge of the reference
range and one on the reference mean rendered identically ("In range") and a
clean phase got a single reinforcing line. Every phase whose metrics are all in
band now also carries **KEEP DOING** and **WORK ON NEXT**: the part of that
phase most worth repeating, and the metric closest to leaving the range - not a
flaw, but the thing that slips first when the athlete tires, and therefore what
earns the next bit of progress.

Which metric each line is about is arithmetic, not judgment. `coach/src/bandFit.ts`
grades an in-band metric by how far it sits from the reference mean as a share
of the distance to the band edge **the athlete is on** (bands are clamped to a
metric's physical limits, so they are not symmetric around their mean), buckets
that into `locked` / `comfortable` / `edge`, and `planCleanPhase` assigns the
two lines. The model is handed that plan and writes only the words - the same
argument `severity.ts` makes for computing severity rather than asking for it.
The deterministic fallback uses the identical plan, so an outage changes the
wording but never which metric it is about.

A clean phase is sent to the model **without its measurements**. Telling it not
to cite numbers it could see did not hold (it wrote "112 degrees against a
reference mean of 132" about an in-band contact); withholding them makes it
impossible instead, via the grounding rule the coach already runs on. Nothing
there is out of band, so a number reads to the athlete as a flaw they do not
have. Nothing new is authored per sport - the lines are assembled from each
skill file's existing `label` and `whyItMatters`, so this works for any skill.

### Which reference clip the app shows

A skill names it: `displayReferenceLabel` in `content/skills/<id>.json`, resolved by
`displayReferenceClip` (skill-registry) for `api/` and `verify-reference-stills`. Without it the
API falls back to the oldest reference row, which is arbitrary - tennis-forehand's oldest was
filmed from behind, footage the pipeline rejects when a user submits it, so every comparison put
a front-view attempt beside a back-view coach. A declared label that matches no clip serves NO
reference rather than a different one, and `npm run verify-reference-stills --workspace scripts`
fails on it. The band still pools every reference clip; this only decides what is displayed.

### Where a tennis contact frame comes from

Pose cannot see the ball, so `contact` is the frame where the racket wrist passes a posture every
stroke of that kind goes through at the ball (`pipeline/src/stroke.ts`). A skill declares the cue
and, with it, exactly one of two levels: `contactAt`, an absolute value in the cue's own units, or
`contactAtFraction`, a share of the cue's range across that swing's own rise. The one-handed
backhand uses the absolute form (its cue reads 0.95-1.18 shoulder widths at the ball on every clip
measured); the forehand uses the fraction, because the ball sits anywhere from 0.36 to 0.84 torso
lengths above the hips depending on the player and an absolute level cannot span that. Measured
against the ball on the eight forehand clips with a hand-read impact frame (2026-09-16), the
absolute level was up to 6 frames early - on a flat-path swing the wrist plateaus either side of
it for twelve frames before contact - and the fraction puts every clip within 3. See
`docs/PIPELINE.md` § 6.6 for the per-clip numbers and the cues that were rejected.

Changing this moves every reference clip's stored `contact`, and `elbowAngleAtContact` is measured
there, so it is always: re-analyse references, rebuild the band, re-render the stills, in that
order (`scripts/reanalyzeReferences.ts` prints the commands).

### Replaying a real upload without a phone

`npx tsx scripts/replayAttempt.ts --api <baseUrl> --skill <id> --video <clip.mp4> --landmarks
<landmarks.json>` runs the app's whole upload path - served skill definition, the app-side gates,
submit-extraction, rendered stills PUT to the signed URLs, polling, coaching - and writes the
results card as one image, phase by phase, with each metric's band. Landmarks come from
`scripts/iosExtraction.ts`, the same Swift extractor the phone runs. It mutates the target it is
pointed at. It does not cover the camera or pass 2's callout stills.

### Reviewed reference frames

The tennis forehand example uses visually reviewed frames from one continuous
stroke. Display frame selections are bound to the exact extraction in
[referencePresentation.ts](skill-registry/src/referencePresentation.ts); rendering,
image signing and joint landmark reads share that selection. Reviewed stills use
versioned paths, keeping older servers and cached images consistent. Scoring and
the pooled reference band retain their measured data; this display correction does
not validate the automatic forehand detector or the band's source curation.

The reference circle uses the reference image's loaded dimensions, including its
letterboxing inside a portrait comparison. Reload the development client for this
JavaScript change. After changing a reviewed frame selection, increment its render
version, run the reference renderer, verify the images, then deploy the API. A new
extraction needs a new visual review. See STATE.md for deployment status.

## Hosting the backend

**The backend is deployed and live** on Supabase project `oshmuikxslystkvdomff` as
two Edge Functions, `api` and `coach-worker`, with anonymous account sessions,
owner-scoped attempt history, a durable coaching worker, and a `pg_cron` recovery
schedule. Base URL: `https://oshmuikxslystkvdomff.supabase.co/functions/v1/api`.

[The deployment guide](docs/DEPLOYMENT.md) is the procedure - migrations, server
secrets, Vault entries, the recovery schedule, acceptance and rollback. Live
acceptance runs from this repo:

```
HOSTED_API_URL=https://oshmuikxslystkvdomff.supabase.co/functions/v1/api \
  npm run hosted-acceptance --workspace scripts
```

That **mutates** the project it is pointed at (two anonymous accounts, one attempt,
one real Anthropic call per run), which is why the URL has no default.

Server tracking (full-video upload, GPU tracker, phase frames, coaching) has its own
check. It needs a clip on disk (never committed) and prints `SKIPPED` with exit
code 2 when `ACCEPTANCE_TRACKING_CLIP` is unset. It also mutates the project
(one account, one attempt, one GPU job, one coaching call) and deletes its account:

```
HOSTED_API_URL=<api url> ACCEPTANCE_TRACKING_CLIP=/path/to/forehand.mov \
  npm run hosted-tracking-acceptance --workspace scripts
```

The local API and coach launcher still work without any of this. The app picks
its backend from `EXPO_PUBLIC_API_URL` in `app/.env`; a URL ending in
`.supabase.co/functions/v1/api` switches on anonymous sessions automatically
(`app/README.md`). Use the hosted URL for a phone, not a laptop LAN address.

## Start here

1. `docs/SYSTEM-MAP.md` - the whole system as diagrams: components, one
   attempt start to finish, pipeline stages, package layers, attempt status.
   Written for an engineer with no context on this repo.
2. `docs/ARCHITECTURE.md` - repo layout, the two pipeline entrypoints, the
   Supabase data model, every API route, known limitations.
3. `docs/PIPELINE.md` - the implementation guide for the pose-analysis math
   itself (phase detection, tolerance bands, DTW, robustness gates) - read
   before touching any stage's logic. Written skill-agnostically: §0 is the
   five things a skill declares, §1-§13 are the mechanics, and
   `basketball-free-throw` is the worked example throughout; `golf-iron-swing`
   is the second real skill, ingested and banded.
4. `pipeline/src/index.ts` - start reading code here.
5. `docs/GENERATING-REFERENCE-CLIPS.md` - the human loop: how to generate
   reference clips in Google Flow, where to put them, and the accept/reject
   checklist. Read it before generating anything, because with ADR 0011's
   gates dropped your own eyes are the only quality check that exists.
6. `content/skills/basketball-free-throw.json` - one skill's declaration
   (frame signals, phases, metrics, laterality, coaching copy), loaded via
   `skill-registry` (`loadSkill`/`listSkillIds`). Each metric's tolerance
   band width (`tolerance`/`ceiling`/`min`/`max`) lives inline on that
   metric under `metrics[]` - see `docs/PIPELINE.md` §7 for how those feed
   the aggregation math. `loadSkill` validates the file on every read
   (`validateSkill`), so a bad edit fails at load time rather than three
   pipeline stages downstream.

   **A phase name is data, never a literal.** `Phase` is `string` and
   `Phases` is `Record<string, number>`, so no code may declare its own phase
   list: every consumer derives one from the resolved `phases` object it was
   handed (`Object.keys(extraction.key_frames)`). Hardcoding
   `['setup','dip','release','followThrough']` is how basketball-shaped
   assumptions silently skipped every golf still - see
   `docs/decisions/0016-skill-registry-verdict.md` item 5.

   The one deliberate exception is `PROTECTED_TEST_DEFAULT_PHASES`
   (`pipeline/src/keyEvents.ts`), a documented fallback for callers with no
   skill in hand. It is named that way on purpose.

   **The app gets that same declaration over HTTP, never by importing it.**
   `GET /v1/skills/:id/content` serves a `definition` object -
   `frameSignals`/`phases`/`metrics`/`validity`, exactly `analyzeAttempt`'s
   fourth parameter - because `app/` runs the analysis on-device (ADR 0015)
   and must not import `skill-registry`, whose default loader reads files on Node. If you add a
   field `analyzeAttempt` reads, add it to `AnalysisDefinition`
   (`api/src/routes/skills.ts`) too, or the app and the server will silently
   disagree about the same clip. Falling back to the protected defaults
   instead of passing a real skill does not degrade gracefully: measuring a
   golf swing with basketball's metric names throws in `alignAndDiff`, since
   golf's reference band contains none of those names.

   **The served definition can be newer than the app's pipeline.** The API
   redeploys on its own; the pipeline the app runs is frozen into its EAS
   build. So `analyzeOnDevice` first runs `findUnsupportedSkillFeatures`
   (`pipeline/src/skillCompatibility.ts`), which lists every measurement,
   strategy, laterality signal, or key this build does not know. If the list
   is not empty, the app says "Update the app" before extracting anything.
   Shipping a skill that uses new pipeline vocabulary therefore means shipping
   a new app build too. When you add a field to a skill type, the compiler
   makes you add it to that module's key tables.

   The same rule covers a skill's **drill catalog**: it may legitimately be
   empty, and an empty one omits `drillNames` from the coach's tool schema
   rather than emitting `enum: []`, which the Claude API rejects outright.

6. **To watch a real clip go through the whole pipeline**, use the
   stage-by-stage debugger — this is the only end-to-end harness that does not
   need the (currently blocked) `app/` binary:

   ```
   npm start --workspace devtools-review     # http://localhost:4500
   ```

   Upload a clip for any skill and watch extraction → phases → metrics → diff
   → coaching → stills stream in live. It does **not** watch files: restart it
   after changing code, or you will verify a stale build.

7. **Adding a new movement** - a golf swing, a barbell squat, anything with
   a body and one repetition? Don't improvise it: use the `adding-a-movement`
   skill. See "Adding a new movement" at the bottom of this file.

## Setup

```
npm install                            # from repo root - hoists deps for all workspaces
cp scripts/.env.example scripts/.env   # fill in SUPABASE_URL / SUPABASE_SECRET_KEY
npm test --workspace pipeline          # pipeline unit tests, no network/Supabase needed
```

**Pose extraction runs on-device now** (ADR 0015) - the official MediaPipe
iOS SDK via a real Expo Native Module (`app/modules/pose-extractor`), with
reference clips processed by the same Swift code in the iOS Simulator on a
Mac (`mac-reference-harness/`, driven by `scripts/ingestReferencesIOS.ts`).
That needs Xcode, `xcodegen`, and CocoaPods - see `docs/decisions/
0015-on-device-ios-extraction.md`. The older Python extractor
(`extractor/`) still works and is kept for comparison, but nothing new
should be built against it:

```
# Only needed for the deprecated Python path (Travis's comparison work, not production):
cd extractor && uv venv --python 3.12 && uv pip install -e ".[dev]" && cd ..
npm run fetch-model --workspace scripts   # 9MB pose model, gitignored
```

MediaPipe has no Python 3.13 wheels yet; `extractor/pyproject.toml` pins the
ceiling so a wrong version fails at venv creation rather than several steps
later.

There is no CI to catch a mistake for you: the GitHub Actions workflow is
disabled while we build the MVP (see `CLAUDE.md` § CI/CD), so run the test
command above yourself before pushing.

Apply the SQL in `supabase/migrations/` (in order, each one once) before running
anything that touches the database. The three hosting migrations are applied by
`node --import tsx scripts/hostingMigrations.ts --apply`, which records each one
with its history row in a single transaction; everything else is applied by hand
via the Supabase Studio SQL editor. Never `supabase db push`: migration `0011` is
unrelated pending cleanup that would go with it.

**Do not re-run an earlier migration to "make sure" it applied.** Several are
written to be re-runnable (`drop policy if exists` + `create policy`), which
makes replaying one look harmless, and it is not: replaying
`0002_storage_policies.sql` recreates blanket `anon` read grants that
`0004`/`0008` exist to remove, silently re-opening public read on both storage
buckets. RLS policies are PERMISSIVE and OR together, so a later migration
cannot restrict what an earlier one grants - it can only drop it. This
happened once already (issue #3). To check what is actually live, query
`pg_policies` rather than replaying SQL, and verify with
`npm test --workspace scripts -- test/rlsIsolation.test.ts` (needs
`SUPABASE_PUBLISHABLE_KEY` in `scripts/.env`; run it through npm, since
`dotenv` resolves `.env` from the working directory).

To ingest reference clips (needs `.env` filled in and the migrations applied):

```
cd scripts
# put generated clips + prompts in scripts/reference-inbox/<skillId>/ first -
# see docs/GENERATING-REFERENCE-CLIPS.md
npm run ingest-references-ios <skillId>   # production: on-device extraction (needs Xcode)
npm run ingest-references <skillId>       # deprecated: Python extraction, for comparison
```

Both read the same inbox, upload the same way, and rebuild the band from
`source='synthetic'` clips only - they differ purely in which extractor
produces the landmarks. Both also cache each clip's skeleton stills into
`rendered-frames` as part of ingestion (`scripts/referenceStills.ts`), which
is what the app's COACH panels display. That used to be a separate manual
`npm run render-frames <skill>` step, and skipping it produced a skill that
ingested, banded and analyzed perfectly while showing "Not detected" in every
COACH panel - `render-frames` remains the backfill for clips ingested before
this, and the recovery if a render fails mid-ingest (it warns, it never fails
the ingest over it).

`npm run verify-reference-stills --workspace scripts` is the read-only check
that every skill's primary reference clip actually has a signable still for
each key-frame phase at the path the API reads today. Run it after any change
to `renderedFramePath`, a reference re-extraction, or a change of primary clip:
the `.png` → `.jpg` switch on 2026-09-12 left basketball and golf showing "Not
detected" in every COACH panel, and nothing else reported it.

`render-frames` and `download-references` both close with a tally
(`Rendered 11 extraction(s), skipped 0.`) and **exit 1 when they did nothing at
all** - every clip skipped, typically because `scripts/downloads/` is empty and
`download-references` has not been run. A partial run stays exit 0 on purpose,
since having only one skill's clips on disk is a normal working state; the skip
count in the summary is what makes it visible. The rule and its wording live in
`scripts/runReport.ts` (unit-tested), so any other looping script in `scripts/`
can adopt it in three lines.

`scripts/analyze-attempt -- --dry-run` runs the
(deprecated) Python attempt path against a downloaded clip for local
rehearsal; the app itself extracts on-device, not through this script.

> **Any stored `reference_bands` row predating #41's or #42's fix is stale.**
> #41 widened phase-detection's smoothing window (`pipeline/src/keyEvents.ts`),
> which moves `setup`/`dip` frame indices; #42 changed which frames laterality
> resolution trusts and raised its confidence margin (`pipeline/src/laterality.ts`).
> Either can change measured metrics. Re-derive with
> `npm run rebuild-band --workspace scripts [skill]` — no re-ingest needed.

## Running it

Three surfaces, in increasing order of what they need from your machine.

**1. The test suites** - no Supabase, no Xcode, no `.env`:

```
npm test --workspace pipeline             # the main gate
npm test --workspace skill-registry       # and coach / supabase-client / reference-bands / api / workers / app
```

**2. The review devtool** - the fastest way to see the real pipeline run on
real stored data, and the only visual surface that works today without an
iOS build. Needs `scripts/.env` filled in:

```
npm start --workspace devtools-review     # http://localhost:4500
```

Its skill dropdown comes from `SELECT DISTINCT skill FROM video_clips`
(`SupabaseStore.listSkills`), so it lists skills that have **ingested clips**,
not skills that have a definition file in `content/skills/`. A skill you just
authored will not appear there until you ingest at least one clip for it. See
`devtools/review/README.md` for what each tab shows.

**3. The app against a real local backend** - needs the reference clips above
already seeded, plus `0005_attempt_processing_status.sql` through
`0009_pose_extraction_source_and_stills_queue.sql` applied (see `0006`'s header
for a manual dashboard step it needs first). `coach-worker` is the only worker
left: the phone extracts (ADR 0015) and draws its own overlays (ADR 0018), and
`mocapWorker` is deleted, so there is no `mocap-worker` command to run.

```
npm run start --workspace api                  # terminal 1
npm run coach-worker --workspace workers       # terminal 2
cd app && cp .env.example .env                 # fill in EXPO_PUBLIC_API_URL
npx expo start --dev-client                    # terminal 3
```

Run the device dev server from an actual `cd app`, not through the npm
workspace - the workspace indirection has broken it before. The
workspace-based **web** command in [app/README.md](app/README.md) is the one
exception, and is verified for the UI demo only.

**Attempt clips are capped at 20 seconds**, on both the record and the library
path (`MAX_ATTEMPT_DURATION_SECONDS`, `app/lib/clipDuration.ts`). This is not a
UI preference: on-device extraction produces ~5 KB of landmark JSON per frame
and every frame goes to `POST /v1/attempts/:id/submit-extraction` in one body,
so clip length *is* payload size. That route raises its own Fastify body limit
to 16 MiB for exactly this reason (`SUBMIT_EXTRACTION_BODY_LIMIT_BYTES`,
`api/src/routes/attempts.ts`); every other route stays at the 1 MiB default.
Raise the cap and you must raise the limit with it, or long clips come back
`FST_ERR_CTP_BODY_TOO_LARGE`. Note that iOS ignores expo-image-picker's
`videoMaxDuration` for a library pick, so the app checks the picked asset's
real duration itself.

**After touching orientation handling in the Swift extractor**, run
`cd scripts && npx tsx verifyRotationHandling.ts`. It encodes the same footage
three ways (upright, stored-clockwise, stored-counter-clockwise) and asserts the
real Simulator extraction agrees on all three. Needs Xcode + ffmpeg and takes a
few minutes, so it is not part of `npm test` - but it is the only thing that
catches a rotated skeleton, and there is no Swift test target.

**Working on the loop without paying for Claude.** Every attempt the coach
worker picks up is one real `claude-sonnet-5` call. While iterating on the
capture/upload/rendering half, start that worker with `COACH_STUB=1`:

```
COACH_STUB=1 npm run coach-worker --workspace workers
```

It serves canned coaching through the same client interface and the same
parse/validation path (`coach/src/stubClient.ts`), so drills, `priorityJoint`
and the flaw-callout stills all still render - only the network hop is gone.
Stub output is stored with `source: 'stub'`, never `'claude'` or `'fallback'`:
a dev switch must not be mistakable for a real Claude outage in a stored row,
and every phase's text is prefixed `[stub]`. The worker prints a warning
banner on startup so a stubbed run is obvious in scrollback.

**`--dev-client`, not plain `expo start`.** The app needs
`app/modules/pose-extractor` (a Swift native module), which Expo Go cannot
load - see that module's own README. `npx expo start --web` still runs and is
how `app/` has been verified so far, but it cannot exercise pose extraction at
all. Getting to a real device build is blocked; `STATE.md` § Blocked has the
current status.


## Adding a new movement

**On the word "skill".** This repo calls the coached thing a *skill*
(`content/skills/*.json`, `skill-registry`, `SkillDefinition`), which collides
with Claude Code's own meaning of the word. This section says **movement** for
the product-domain thing and reserves *skill* for the Claude Code artifact.
Nothing has to be athletic - the pipeline needs a body, one repetition, and a
camera, not a sport.

A new movement is a JSON declaration plus additions to the shared vocabulary -
never a branch on skill id inside `pipeline/`
(`docs/decisions/0016-skill-registry-verdict.md`). The workflow for getting
there is packaged as a skill, built from what `golf-iron-swing` actually cost:

```
.claude/skills/adding-a-movement/
  SKILL.md                        the 9-phase workflow, one gate per phase
  references/vocabulary.md        every declarable field, and what validateSkill enforces
  references/traps.md             what has already gone wrong, with the measured evidence
  templates/skill-template.json   a starting point that already passes validateSkill
```

Phase 1 is a **human-in-the-loop** step, and the three tools it runs on live in `scripts/`:

| Command | Answers |
|---|---|
| `npm run harvest-youtube --workspace scripts -- "<movement> slow motion side view"` | Candidate footage onto disk, raw and unreviewed. |
| `npm run probe-movement --workspace scripts -- <landmarks.json>` | Is this clip usable? Detection rate, body continuity, how far the athlete travels, every signal's extrema, an ASCII trace for locating repetitions. |
| `npm run overlay-frames --workspace scripts -- <video> <landmarks.json> <frames...>` | Is the pipeline tracking the person you think it is? Draws the extracted skeleton back onto real frames. No numeric check replaces looking. |
| `npm run extract-clip --workspace scripts -- <clip.mp4> --out <clip.json>` | Landmarks through the **production** extractor (MediaPipe iOS SDK via `mac-reference-harness/`, ADR 0015), with the athlete already picked out of however many people are in frame. Not `extract_poses.py` — that Python path still runs but is not what ships. |
| `npm run select-moving-subject --workspace scripts -- <clip.json>` | Inspect or override that choice: every detected person as a track with its scores, `--track N` to export a runner-up, `--by vertical` to rank by height change. |
| `npm run cut-segment --workspace scripts -- <video> --start S --end E --skill <id> --out <name>` | Cut one repetition, with provenance, without a keyframe shift. Optional `--crop` removes a second body; `--preview` judges the crop first. |

The agent harvests, screens and verifies; **you pick which range is the repetition to coach**,
because only a person can say that. Then the agent verifies what came back.

### Using it

**In Claude Code** (either machine - it is committed, so both sessions get it):
ask for the work in plain language - *"add a tennis groundstroke"*,
*"golf's phase detection misfires on this clip"* - and the skill is picked up
by its description. To force it, invoke it by name: `adding-a-movement`.
Announce it and follow it in order; each phase has a gate that must pass
before the next one starts.

**By hand:** read `SKILL.md` top to bottom before touching a file, then keep
`references/vocabulary.md` open while authoring the JSON and
`references/traps.md` open while ingesting. Copy
`templates/skill-template.json` to `content/skills/<id>.json` and replace
every `REPLACE-` string.

### What the phases are

Names only - the gate that must pass before each one ends lives in `SKILL.md`,
and is not repeated here.

`0` expressibility vs ADR 0016's four hard limits · `1` clips (2 committed pose
fixtures + 5-6 curated reference clips) · `2` **ground truth** (hand-read phase
frames, smoothing sweep, metric spread) · `3` extend the vocabulary, TDD ·
`4` author `content/skills/<id>.json` · `5` `pipeline/test/<id>Skill.test.ts`
against the real fixtures · `6` ingest and build the band · `7` end-to-end run
through `devtools/review` · `8` `STATE.md` / `SESSION-NOTES.md` / `Closes #N`.

Do them in that order. Phase 2 is what decides whether the skill works at all,
and it is the one people skip.

The two commands that prove a movement exists at all:

```
npx tsx -e "import {loadSkill} from 'skill-registry'; console.log(loadSkill('<id>').name)"
npm test --workspace pipeline
```

**Phases resolving is not the movement working.** Golf resolved all four phases
correctly for days while producing zero coaching and zero stills, and still
reported `processing_status='complete'`. That is what phase 7 exists to catch.

### Phase labels

The app formats hyphenated and camel-case phase names for display rather than
maintaining a basketball-only label map. `PhaseDecl` still has no custom
`label` field. See [app/README.md](app/README.md) for the presentation structure.

### Comparison-first results

Integrated into `main` after review on `codex/results-ui-brainstorm`, following the approved
[comparison and pose-overlay design](docs/design/results-ui/brainstorm.md).
The results card pairs athlete/reference photos, shows each person's own skeleton and
a coach-selected joint circle, supports **Show pose**, phase selection and enlargement,
and puts the selected phase's explanation and local video replay behind **Explore breakdown**.
Production copy comes from the actual coaching response.

Clean companion images make the pose toggle possible. Capture and retry upload original
phase images; reference rendering writes clean companions before annotation. Delete-my-data removes both image versions. Older annotated
images remain supported with an explicit embedded-pose notice. No database migration or new
native dependency is required. See [implementation and rollout notes](docs/design/results-ui/implementation-plan.md).

Local visual check (real media, sample coaching; no cloud access):
1. `node docs/design/results-ui/app-preview-fixture.cjs`
2. From `app/`: `EXPO_PUBLIC_API_URL=http://127.0.0.1:8799 EXPO_OFFLINE=1 npx expo start --web --port 8091`
3. Open `http://localhost:8091/session?skill=tennis-forehand&justSubmittedAttemptId=comparison-preview`.
4. From the root: `node --test docs/design/results-ui/app-preview.test.cjs`.

The earlier [interactive concepts](docs/design/results-ui/layout-comparison.html) and
[real-footage prototype](docs/design/results-ui/real-footage-browser.html) remain design
artifacts. The backend from commit `00871f6` is deployed to production (API v22, coach-worker v21), with
16 clean display-reference images. The approved UI and backend source are now integrated
into main. The UI needs Expo or an app release; no app binary/update was shipped by this merge.
Travis approved the UI; native capture, upload and playback have no new automated device proof.


### Local checkout synchronization — 2026-09-22

The primary checkout has been pulled to `a59a0b7`, with the approved results UI.
Pre-existing pose-analysis and extraction changes remain local and uncommitted,
with their staged/unstaged split preserved. They are not part of the deployed backend.
An EAS build from this dirty checkout includes those local changes; use a clean checkout
of origin/main when the build should contain only the approved release.
Pre-pull files and patches are backed up at
`/private/tmp/shazam-before-main-pull-20260922`; the named Git stash is also retained.

### Releasing the tracking and tennis corrections

The native extractor now preserves its four-argument `extract` method and exposes
multi-person extraction through `extractMulti` for supervised tooling. Phone uploads
use the original single-person `extract` path: the three-person default disabled
MediaPipe's landmark smoothing and rejected the previously accepted forehand IMG_1021.
This September 25 correction needs a JavaScript reload, not another native build.
Acceptance thresholds are unchanged; automatic multi-person phone analysis is deferred
until its measurements are validated. See the release checklist for the real-clip test.
Tennis uses versioned `stroke_*_v2` strategies, while original definitions remain readable.
The deployment check now rejects stale measured metrics as well as moved phase frames.
See [the release checklist](docs/tennis-tracking-release.md) for the measured calibration
changes, native toolchain prerequisite, verification, and coordinated rollout order.

### Re-track reference clips with the GPU tracker

Two reviewed steps (`scripts/trackReferences.ts`), so a person sees what gets
written and Graphics Processing Unit (GPU) time is paid once:

1. **Track.** `npm run track-references --workspace scripts -- <skill> [--only <label,...>]`
   prints a spend preview and stops: clip count, seconds of video, a pessimistic
   A10 estimate at the `tracker/README.md` rate, the worst case if every call ran
   to `call_track.py`'s 960 s cancel bound, and this cycle's `modal billing summary`.
   Add `--confirm-spend` to track. Each clip is tracked once by a direct call of the
   deployed tracker (`uv run --project tracker python tracker/call_track.py`, request
   on stdin, `callbackUrl: null`), not the HTTP submit endpoint. The tracker uploads
   to `tracks/<skill>/reference-runs/<runId>/<clipId>.tracks.json.gz`, and that
   object is never rewritten. The review report is saved after every clip in the
   same Storage folder, as `report.json`. No database row is written. The run prints
   its run id and, per clip, phases, side, laterality confidence and every change
   against the clip's current row. Ctrl-C or SIGTERM cancels the running Modal call
   and starts no further clip.
2. **Apply**, after a person has reviewed every clip:
   `npm run track-references --workspace scripts -- <skill> --apply --run <runId> [--only <label,...>]`.
   No GPU call. It re-analyses each clip from exactly the stored tracks. It writes
   nothing if any result (phases, side, metrics) differs from the report, or if the
   clips' tracker versions differ. Otherwise it writes one `gpu_server` row per clip
   that points at the tracker's own upload and records `gpu_seconds`. Re-running
   skips clips already written from that run. A failed insert never deletes the
   tracks object.

A failed clip makes the run print **DO NOT rebuild bands** with the failed labels;
re-track only those with `--only`. Apply prints "rebuild bands" only once every
reference clip of the skill has a `gpu_server` row from one tracker version, then
lists `rebuild-band`, `download-references` + `render-frames`,
`verify-reference-stills` and `verify-reference-phases -- --fail-on-drift`.

Configuration: `SUPABASE_URL` and `SUPABASE_SECRET_KEY` in `scripts/.env`, the
logged-in `modal` profile, and the tracker environment from `tracker/README.md`
(its `dev` extra provides `modal`). The shared
[Modal budget policy](docs/DEPLOYMENT.md#modal-budget--required-for-every-agent)
applies, including its $30 monthly cap. Run folders that are never applied stay
in Storage; they are harmless, and sweeping them is separate work.

`reanalyze-references` and the deploy gate `verify-reference-phases` re-analyse a
server-tracked row from its stored tracks with their object tracks, through the
same `analyzeStoredReference` helper, so a ball-measured tennis contact is not
reported as drift. A change in `phase_seek_ms` alone (read only for attempts) is
repaired on tracked rows but never puts a skill on the rebuild list. Legacy
on-device rows get no seek map.

Live re-tracking, human review, apply and band rebuilds remain pending; local
tests use fakes and do not validate hosted reference calibration.

Verification 2026-11-11: pipeline 505, API 158, focused reference scripts 17 pass; exact check-state passes. Live L4 check never started (Modal capacity unavailable). Cancellation requested; unused tracker app stopped and confirmed tasks=0; scratch cleanup confirmed. Tracker needs redeployment for next live check. Metered Modal usage remained $0.01031854 at last read. No reference rows or bands changed.

Live verification retry: Retry after Travis redeployed: live call exceeded 180 s waiting for L4 capacity, never started. SDK cancellation requested; app stopped because call list still showed pending. Scratch cleanup succeeded. User deferred remaining tasks. Tracker needs redeployment for next live verification.

Tracker GPU selection: A10 replaces L4 after repeated L4 capacity waits. References and attempts must both use A10 before cutover; the US$30 gross monthly limit remains in force.

Latest tracker verification: A10 deployed and live-verified on forehand-a8749840ad: 78/78 body frames, ball 10/78 and racket 74/78 at confidence >=0.5, tracker 1.0.0, 51.0 GPU seconds; parsed tracks and phase analysis succeeded (ready19, backswing40, contact47, finish51). Added libegl1/libgles2 required by MediaPipe, then recreated deployment to clear old containers. Temporary remote output deleted. Month metered usage $0.16069315, billed $0 at last read; $30 gross cap unchanged. Real contact accuracy and reference-band rebuilds remain pending.

User-video verification 2026-11-12: IMG_1039.MOV processed on A10 in 65.3 GPU seconds. 52/52 body frames, racket 49/52 and ball 2/52 at confidence >=0.5. Pipeline contact frame23 (766.667 ms) equals pose-only fallback; confident ball frames34/49 are outside impact, so ball/string contact accuracy remains unverified. Temporary cloud video and tracks deleted successfully; local results retained in plan scratch. No reference rows/bands changed.

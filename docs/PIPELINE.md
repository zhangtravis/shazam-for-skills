# Analysis Pipeline Implementation Guide

**Purpose of this document:** a complete, standalone implementation guide for the
pose-analysis pipeline (pose extraction → feature extraction → phase detection →
multi-clip reference aggregation → alignment/diff → feedback generation →
rendering) for **any body-pose skill**. It is written so that an implementer can
follow it directly and reach a correct, working pipeline without re-deriving
anything that has already been worked out here. Every directive below exists
because the naive/obvious approach was tried conceptually and found to fail in a
specific, characteristic way — the failure mode is described alongside the
correct approach so you can recognize it immediately if you drift toward it.

No source code is included here. Everything below is architectural and
procedural: what to do, what not to do, why, and what numbers to expect from a
correctly working implementation so you can tell early if something is off.

**How to read it.** §0 defines the small set of things that are genuinely
per-skill. §1–§13 are the skill-agnostic mechanics; they refer to phases and
metrics by the *role* a skill assigns them, never by a hardcoded name. Where a
concrete number or failure mode was only ever observed on one skill, it is
labelled as such — the mechanism generalizes, the calibration figure may not.

**Worked example throughout: `basketball-free-throw`,** the only skill
implemented today (`docs/ARCHITECTURE.md`). Its evidence is kept because it is
real: every trap below was hit on real footage of that skill. Treat the free
throw as the instantiation you can check your reasoning against, not as the
subject of the document.

---

## 0. What is per-skill, and what is not

A skill is a **declaration**, not a code path. To run this pipeline, a skill must
supply exactly these five things, and nothing else in §1–§13 should need to know
which skill it is running:

| # | The skill declares | Consumed by |
|---|---|---|
| 1 | **Joint chains and derived signals** — which landmark triples form angles, which distances form ratios, which single series drive timing | §3, §5 |
| 2 | **Phase set**, and for each phase a **detection strategy** plus the signal and anchor it runs against | §6 |
| 3 | **Metric set** — each metric bound to exactly one phase, and to a visibility group (the joints it actually needs tracked) | §5, §7, §13 |
| 4 | **Laterality model** — which limb(s) the metrics are measured on, and how that is decided per clip | §4 |
| 5 | **Coaching assets** — cue instructions, and a drill catalog whose entries are keyed by metric name | §10 |

### 0.1 The free throw, concretely

| Generic role | `basketball-free-throw` |
|---|---|
| Anchor phase (most feature-distinctive instant) | `release` |
| Loading phase (searched backward from the anchor) | `dip` |
| Stance phase (searched backward from loading) | `setup` |
| Derived phase (fixed offset, never independently detected) | `followThrough` |
| Timing signal | wrist height (image-space y) |
| Stance signal | knee angle |
| Laterality model | dominant limb, arms |
| Metrics | the six in §5.2 |

### 0.2 Where these declarations live today — read this before trusting the table

**All five are now declared as data, per skill, in `content/skills/<id>.json`
— but 1 and 2 only select from a still-TypeScript fixed library; they are not
free-form code.** This table reflects issue #11 sequencing steps 1–5 (done);
steps 6–8 (`referenceView`'s mixed-view warning, `bilateral_symmetric`
laterality, and a second skill to actually prove the bet) are still open —
see `docs/superpowers/specs/2026-08-23-skill-registry-design.md`.

| # | Declaration | Data lives in | Fixed library it selects from (still TypeScript) |
|---|---|---|---|
| 1 | Joint chains and derived signals | `frameSignals[]` (name + which measurement fn + params) | `MEASUREMENTS` registry, `pipeline/src/measurements.ts` (delegates to `angles.ts`/`landmarks.ts`) |
| 2 | Phase set + detection strategy | `phases[]` + `phaseOrder` (name + strategy + params) | `STRATEGIES` registry, `pipeline/src/strategies.ts` |
| 3 | Metric set | `metrics[]` (name, phase, signal, visibility, inline tolerance) | none — `computePhaseMetrics` (`pipeline/src/metrics.ts`) walks `metrics[]` generically, no per-metric code |
| 4 | Laterality model | `laterality` block, typed as `LateralityConfig` (`pipeline/src/laterality.ts:15`) | `resolveLaterality`; only `model: 'dominant_limb'` is implemented |
| 5 | Coaching assets | `instructions` + `drillCatalog` | none |

Declaration 4 became data when `resolveLaterality` replaced the old
visibility-based `pickShootingSide` — see §4.2 and ADR 0003. It is declared
per-skill, but only `model: 'dominant_limb'` is implemented, since it is the only
model any skill currently declares (`bilateral_symmetric` is step 7, still open).

Declarations 1–3 became data in issue #11 steps 1–5: `pipeline/src/skill.ts`
defines `SkillDefinition`/`FrameSignalDecl`/`PhaseDecl`/`MetricDecl`;
`extractFeatureSeries` (`features.ts`) computes exactly a skill's declared
`frameSignals`, `detectPhases` (`keyEvents.ts`) walks a skill's declared
`phases[]` and dispatches to `STRATEGIES` by name, and `computePhaseMetrics`
(`metrics.ts`) walks a skill's declared `metrics[]`. Each still calls into a
fixed, hand-written library for the actual per-signal math or per-strategy
search — a skill cannot invent a wholly new measurement or search strategy
without a TypeScript change to that library, only choose among what's already
registered there.

`content/skills/*.json` is read at runtime, via `skill-registry`'s
`loadSkill`/`listSkillIds`, by `workers/src/coachWorker.ts`,
`api/src/routes/skills.ts`, and `scripts/ingestReferencesIOS.ts` (the
deprecated Python-path equivalent, `scripts/ingestReferences.ts`, also reads
it) — it is production configuration, not a fixture. `workers/src/mocapWorker.ts`,
which used to need only a skill id for storage paths (not the declared
content), is deleted outright as of ADR 0018 — extraction, laterality
resolution, and now overlay rendering all moved on-device, leaving
`coachWorker.ts` as the only worker.

**A second skill can now be added with zero TypeScript changes, but only if
it stays inside what's already registered.** `content/skills/` is one file
per skill (`skill-registry`'s `listSkillIds` reads the directory), not the
single-JSON-object file it used to be, so adding a skill is "drop a new
`content/skills/<id>.json`," not "grow the existing one." That file is
enough as long as the skill: needs only measurements already in
`MEASUREMENTS` and phase strategies already in `STRATEGIES` (declarations 1
and 2's fixed libraries, per §0.2's table above), and needs only
`model: 'dominant_limb'` laterality (declaration 4 — `bilateral_symmetric`
isn't implemented yet). A skill that needs a new measurement, a new phase
strategy, a new laterality model, or (until step 6 lands) a `referenceView`
mix-warning still needs a TypeScript change to the relevant library.

This — registry + phase-strategy library + data-driven metrics — is **issue
#11**, sequencing steps 1–5 of
`docs/superpowers/specs/2026-08-23-skill-registry-design.md` (done); ADR
`docs/decisions/0003-laterality-model.md` already specifies the laterality
half and is Accepted. Issue #22 is the proof this was actually built for: a
non-basketball skill (`golf-iron-swing.json`, spec step 8) that works with
**zero** TypeScript changes — not yet authored, since it needs real ground-truth
clips (steps 6–8 are still open).

Nothing in §1–§13 assumes the registry exists. The sections are written against
the five declarations because that is the shape the mechanics actually have —
which is also the fastest way to notice if the abstraction is wrong. **If a new
skill needs a mechanism that is not one of the five above, that is a finding
worth writing down, not a special case worth quietly adding** (issue #11's own
stated risk).

---

## 1. Environment & dependencies

- Python environment via `uv` (`uv venv`, `uv add`, `uv run`).
- Required libraries: `mediapipe`, `opencv-python-headless`, `numpy`. Add
  `matplotlib` if you want diagnostic plots during development. Add
  `supabase` (the Python client) and `python-dotenv` for reference-clip access.
  Add `anthropic` for the feedback-generation call.
- **MediaPipe distribution warning:** current `mediapipe` builds expose only the
  new Tasks API. They do **not** ship the legacy `mp.solutions` module (no
  `mp.solutions.pose`, no `mp.solutions.drawing_utils`). Do not spend time
  trying to import it — it will not resolve. Any skeleton-drawing code must be
  written by hand against raw landmark coordinates using a plain 2D drawing
  library (e.g. OpenCV's line/circle primitives). This is a small amount of
  code (the topology is fixed and standard, see §3) and is not a meaningful
  time cost once you know not to look for the built-in helper.
- **Model asset:** the Tasks API's Pose Landmarker requires an explicit model
  bundle file (a `.task` file), not just a pip install. Download the official
  MediaPipe Pose Landmarker bundle before running anything:
  `https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_full/float16/latest/pose_landmarker_full.task`
  The "full" variant is the right balance of accuracy vs. speed for this use
  case; "lite" and "heavy" variants exist at the same path pattern if you need
  to trade off differently. This is a one-time ~9MB download, not something to
  fetch per run.
  - This bundle covers **whole-body skills** — the 33-point body topology, which
    is what `estimator: "body"` in `content/skills/basketball-free-throw.json` means. A skill whose
    coaching depends on fingers or gaze (a grip, a stick handle, a throwing
    release measured at the fingertips) needs a *different* estimator bundle,
    and everything downstream of §3 would be reading a different landmark
    topology. No such skill exists today and no non-body estimator is wired in;
    treat `estimator` as the declared seam, not as working support.
- Run the Pose Landmarker in **VIDEO** running mode (not IMAGE mode) when
  processing a clip frame-by-frame — VIDEO mode takes a monotonically
  increasing per-frame timestamp and gives temporally-consistent tracking;
  IMAGE mode treats every frame as an independent, unrelated image.
- Supabase note: the private storage bucket holding reference clips is named
  generically (something like `reference-videos`); the skill identifier
  (e.g. `basketball-free-throw`) is a **path prefix inside that bucket**, not
  the bucket's own name — that is what lets one bucket hold every skill. Confirm
  the actual bucket name by listing buckets rather than assuming the skill slug
  is the bucket name — this is an easy, completely silent wrong assumption
  (you'll get a 404 "bucket not found," not a permissions error, if you guess
  wrong). Buckets are private — you need a service/secret key, not a
  public/anon key, to list or download. Path construction goes through
  `supabase-client/src/paths.ts`, never an inline template string.

---

## 2. Pose extraction (detector + landmark model)

Nothing in this stage is skill-aware: it produces the full landmark set for
every frame, and later stages select from it.

- For every frame, request **both** coordinate spaces the Pose Landmarker
  provides:
  - Image-space landmarks (normalized 0–1 relative to the frame) — use these
    **only** for placing rendered overlays on top of the original video pixels,
    and for timing-only signals (§5.1).
  - World-space landmarks (metric, in meters, roughly relative to the hip
    center) — use these for **every** angle or distance computation. Never
    compute a joint angle from image-space coordinates: image-space is
    distorted by camera distance and framing, so the same physical angle
    produces different image-space numbers depending on how far away or how
    zoomed the camera is. World-space is the camera-distance-invariant
    representation and is what all metric math must be built on.
- **Video rotation:** phone-recorded video containers frequently carry
  rotation metadata that a naive frame-by-frame decode loop ignores, silently
  producing sideways frames (and therefore sideways landmarks and sideways
  rendered output). Normalize orientation from the container's rotation
  metadata before frames reach the pose model. Verify this explicitly with at
  least one portrait-oriented clip — a decode that "looks right" on a
  landscape test clip can still be wrong on portrait phone footage.
- **Expected detection rate:** on a clear, well-lit, full-body-in-frame clip,
  expect detection on essentially every frame (visually, ~100%). If you see a
  meaningfully lower detection rate, suspect framing/lighting/occlusion in the
  source clip before suspecting the model or your integration code.
  - This expectation is set by *curated* footage. Skills filmed on the ground
    (floor work), in water, or with heavy equipment occlusion will not reach it,
    and that is a property of the skill, not a bug — but it does mean the
    per-metric visibility gating in §13 carries more weight for those skills.

---

## 3. Coordinate systems & landmark reference

- **Sign-convention trap (important, easy to get backwards silently):**
  MediaPipe's world-space landmarks use a **y-down** convention, the same as
  image space — a *smaller* (more negative) y value is *higher up* physically,
  not larger. This is not the "y increases upward" convention many 3D graphics
  contexts default to. Any formula that needs an "up" reference vector must
  use the direction of decreasing y, not increasing y. Do not assume either
  direction — verify empirically against one known frame where a limb is
  clearly raised overhead (that limb's distal joint should have the smallest/most
  negative y of the chain in that frame) before trusting any angle formula that
  depends on "up." Getting this backwards does not crash anything — it silently
  produces a plausible-looking but wrong number (e.g. an angle-from-vertical
  that is off by roughly 180° minus the true value), which is much harder to
  catch later than a crash would be.
- **Landmark indices** (standard MediaPipe Pose 33-point topology; left/right
  pairs given as `(left, right)`): shoulder `(11, 12)`, elbow `(13, 14)`,
  wrist `(15, 16)`, hip `(23, 24)`, knee `(25, 26)`, ankle `(27, 28)`. These are
  fixed, standard, publicly documented indices — do not re-derive them, and do
  not assume a different ordering. The topology is a property of the estimator
  (§1), not of the skill.
- **Which of them a given skill uses is a per-skill declaration** (§0, item 1),
  expressed as joint chains. The six pairs above are the chains the free throw
  needs; a lower-body skill would declare hip–knee–ankle chains and never touch
  the elbow indices. Do not hardcode a skill's subset into shared code — the
  index constants are shared, the selection is not.
- Generic three-point joint-angle formula (e.g. elbow angle from
  shoulder–elbow–wrist, knee angle from hip–knee–ankle): the angle at the
  middle point formed by the two rays to the outer points, computed via the
  standard vector dot-product/arccosine relationship, using world-space
  coordinates for all three points. One function, any chain — nothing about it
  is skill-specific.

---

## 4. Canonicalization, then laterality (left/right) determination

Two stages, in this order, both running on world landmarks before any
feature is computed - `pipeline/src/canonicalize.ts` and
`pipeline/src/laterality.ts`. See `docs/decisions/0005-canonicalization.md`
and `docs/decisions/0003-laterality-model.md` for the full decisions; this
section is the implementation-level detail.

### 4.0 One-frame pose glitches are dropped first

Before either stage, `dropPoseGlitches` (`pipeline/src/poseGlitches.ts`) marks
undetected any frame whose whole body sits 0.3+ torso lengths from BOTH
neighbours while the neighbours agree with each other. That is MediaPipe
folding the skeleton into a vertical line (hips at the knees) for one frame,
usually at the top of a follow-through: 6 of 23 phone tennis clips carry one
(measured 0.58-2.07 torso lengths away and back). It read as an editing cut to
`stroke.ts` and as a real pose to any phase landing on it. An editing cut jumps
and stays, a left/right label swap is read mirrored (as `bodyJumpImage` does),
and neither is dropped; across 7,000+ fixture frames nothing else matches.
Both `analyzeAttempt` and `deriveRenderableClip` run it, so a reference and an
attempt are cleaned the same way. Frames are marked, not removed, so indices
and timestamps stay put.

### 4.1 Canonicalization

MediaPipe's world-space landmarks are camera-relative: the x-z plane's axes
are defined by the camera's own position, not by the subject's body, so two
clips of the same real motion filmed from different azimuths produce
landmark coordinates in different frames of reference. Canonicalization
estimates a single yaw angle per clip (the shoulder-line direction,
averaged over the whole clip - `computeCameraOrientation`) and rotates every
frame's world landmarks by its negative, about the vertical (y) axis only,
so every clip ends up in the same body-relative frame: x = the subject's own
left-right axis, z = their own forward direction.

**What this measurably changes today: nothing, for the six contract
metrics.** Verified in `pipeline/test/canonicalize.test.ts` against both
real fixtures: `elbowAngle`, `kneeAngle`, `elbowFlare`, and
`stanceWidthRatio` are numerically identical before and after
canonicalization, to floating-point precision. This isn't a bug in the
canonicalization stage - it follows from the six metrics' own formulas.
`elbowAngle`/`kneeAngle` are single-joint angles (all vectors emanate from
one point), which any rotation preserves. `elbowFlare` is measured against
a FIXED reference vector `(0,-1,0)` that is itself aligned with the
rotation axis, so a rotation about that axis leaves the angle to it
unchanged. `stanceWidthRatio` is a ratio of two Euclidean distances, which
any rigid rotation preserves. None of the four needed a body-relative frame
to already be azimuth-comparable.

The value of canonicalization is what it enables going forward, not a
score change on today's fixture pair: a future metric that decomposes a
vector into its lateral vs. forward components (e.g. a true "does the
elbow flare sideways vs. reach forward" split, rather than the current
single combined angle) is NOT azimuth-invariant without a shared body-frame
- and storage of a body-relative frame is also what a future renderer needs
to draw a consistent left/right overlay regardless of which angle a clip
was filmed from. Establish the frame now, cheaply, rather than needing it
later and having no clip to retrofit it onto.

**What canonicalization does NOT fix:** MediaPipe's own per-view estimation
noise. Monocular depth accuracy still varies with self-occlusion regardless
of any coordinate rotation - see §4.2 below for a concrete case where this
noise, not an axis mismatch, was the actual problem.

### 4.2 Laterality

The clip's dominant/working limb is auto-selected per clip via a declared
per-skill config (`LateralityConfig` - `model`, `limbSet`, `signal`,
`landmark`), not a hardcoded function - see
`docs/decisions/0003-laterality-model.md` for why (it has to generalize past
"shooting arm" to legs, to bilateral skills, and to skills where the
left/right asymmetry itself is the metric). Only `model: 'dominant_limb'`
is implemented today, since it's the only one any skill declares. The
production skill config (`content/skills/basketball-free-throw.json`) uses `signal: 'excursion'`
- see below for why, and for why `peak_height` (the original choice) was
wrong in a way that isn't just an implementation bug.

**Bug #1 (occlusion noise, fixed by confidence gating):** the first
implementation picked the side whose declared landmark (e.g. wrist) reached
the more extreme `peak_height` across the WHOLE clip, with no confidence
check. On `real-clip-free-throw-right` - a side-view clip with one clearly-
tracked shooting arm - this picked the WRONG side. The far (occluded)
wrist's world-y hit a more extreme "peak" at frame 44 than the near,
correctly-tracked wrist's actual release at frame 116 - confirmed by
rendering both frames and by checking the far wrist's own image-space
visibility at frame 44: **0.23**, against the near wrist's 0.92 at that
same frame and 0.96 averaged across the whole clip. MediaPipe still returns
SOME world-space estimate for a landmark it can't see, and that estimate is
frequently a poorly-constrained guess, not a measurement. An occluded
landmark's noise can be MORE extreme than the true signal, not just
flatter or attenuated - a global peak/excursion/angular-velocity
computation with no confidence check has no defense against this and can
confidently pick the wrong limb.

**The fix:** every signal is gated on per-frame, per-side tracking
confidence before it's computed at all (`CONFIDENCE_LANDMARKS` in
`laterality.ts`, threshold matches `metrics.ts`'s existing `MIN_VISIBILITY`
= 0.5) - a candidate side's frames are simply excluded from its own signal
computation once their relevant landmarks' image-space visibility drops
below the bar. This is the same principle §12's "render it and look" already
argues for, applied to a stage that didn't exist yet when that principle was
written: a computed statistic that looks implausible turned out to be
correct-looking on paper and wrong in fact, and the discrepancy was only
findable by rendering the actual frame.

**Bug #2 (peak_height is conceptually wrong for a two-handed motion, fixed
by switching to excursion):** confidence gating fixes occlusion noise, but
it does NOT fix a second, separate problem that surfaced on back-view
clips, where BOTH arms are visible throughout and there's nothing to gate
out. `peak_height` measures a single frame's extreme world-y - i.e. how
high the wrist ultimately got, not what the arm DID to get there. On a
free throw, the guide hand rides alongside the shooting hand for most of
the motion and can legitimately reach a HIGHER final position than the
shooting hand (measured on `real-clip-free-throw-back`: shooting-arm wrist
peak 0.941, guide-arm wrist peak 0.973 - the guide hand 3.3% higher).
`peak_height` picked the guide arm on this clip - not noise, not a
detection failure, just the wrong question. "Which hand ended up highest"
and "which arm did the shooting motion" are different questions, and nothing
about confidence gating touches that gap.

`excursion` (3D bounding-box diagonal of the landmark's position range
across the clip) asks the right question instead - range of motion across
dip → rise → release → follow-through, not final position - and is
empirically correct where `peak_height` wasn't (8/8 vs 4/8 on the clips
checked so far; see `laterality.ts`'s `excursionSignal` doc comment for the
measured numbers). Confidence gating and excursion are a complementary
pair, not substitutes for each other: gating fixes the occlusion/side-view
failure mode (delete the untracked arm's noise entirely), excursion fixes
the back-view failure mode (both arms tracked fine, nothing to delete, need
to distinguish by motion instead of position).

**Even excursion has a real, honest limit, which is why there is now an
abstention mechanism.** `real-clip-free-throw-back`'s release is visually a
near-symmetric two-handed finish (both arms extend together toward the
rim) - confirmed by rendering the release frame directly - and its two
excursion signals come out just 0.5% apart, in the same range as the OLD
visibility heuristic's own "essentially a coin flip" margins. This is
physical, not a measurement bug: both hands travel together until release
on a well-formed shot, so their bounding boxes are close by construction.
`resolveLaterality` now returns `confident: boolean` alongside `side`
(`marginRatio` between the two candidate signals, gated against
`CONFIDENCE_MARGIN_RATIO = 0.05` - raised from an initial 0.01 after the
on-device parity experiment measured that floor was too low: two real clips
(`woman-right`, `woman-left3`) cleared 1% and still independently flipped
sides between Python and iOS extraction of the SAME clip, while every clean
clip in the corpus sits at 13%+ - see ondevice-parity-findings.md and
laterality.ts's own doc comment for the full numbers). `resolveLaterality`
is also now run on `longestLateralitySegment` (validity.ts), not the raw
clip, for this exact reason: a hallucinated tail after tracking is lost
(camera pans away, MediaPipe keeps returning isolated plausible-looking
garbage) can otherwise inflate the excursion computation enough to flip the
pick on its own. `checkLateralityConfidence` in `validity.ts` turns
`confident: false` into a hard failure for a live attempt (`analyzeAttempt`
rejects with `ambiguous_laterality`, AFTER the gross degenerate-input
checks in `checkAttemptValidity` so a genuinely empty/no-person clip still
reports the more specific `no_frames`/`low_detection_rate`/`no_person`
reason - see `analyzeAttempt.ts`'s stage doc comment). For a curated
reference clip there's no live user to re-prompt, so
`reference-bands`' `rebuildReferenceBand` instead excludes an unconfident
clip's metrics from the pooled tolerance profile (still writes its
`pose_extractions` row - that's raw history, useful regardless of
confidence - just doesn't let it define the band). This check lives in
`rebuildReferenceBand` specifically, not in whichever script happens to be
ingesting a clip that day, so every current and future ingestion path
(`scripts/ingestReferences.ts` today, a future HTTP route per #12/#13)
inherits it automatically rather than each one needing to remember to check
`analyzeReferenceClip`'s `lateralityConfident` field itself. Treat a
resolved side on a back/front-view clip as
lower-confidence than on a side-view clip on principle, but check
`confident`/`marginRatio` directly rather than eyeballing camera angle -
some back-view clips still clear the bar (see `laterality.ts` test fixtures
for measured examples of both).

**Two more laterality declarations exist since 2026-09-14, both measured on
real clips rather than chosen:**

- **Golf declares `model: 'stance_handedness'`** (`resolveStanceHandedness`).
  Both hands hold the club, so "which arm moved more" has no answer. It reads
  the direction the hands orbit the body between the top of the backswing and
  the follow-through (`swingRotation` in `swing.ts`: swept area over mean
  squared radius, in the horizontal world plane) - label-free, so a pose model
  swapping left and right on a golfer seen from behind cannot flip it; only a
  mirrored (selfie) video can. Correct on all 19 real golf clips (12 organic,
  about half left-handed). The first version summed per-frame angle changes
  and read a right-handed tour swing as left, because the hands pass within
  1-2 cm of the vertical axis mid-downswing.
- **Both tennis skills declare `signals: ["excursion", "wrist_bend"]` with
  `minMarginRatio: 0.1`.** `excursion` alone picked the wrong arm on two band
  clips. `wrist_bend` is the median angle between forearm and hand - a hand
  gripping a racket is bent back at the wrist, a free hand is not - counted
  only on frames where BOTH arms are confidently tracked (gating each side on
  its own frames biased a back-view clip into a confident wrong answer). The
  signed margins are summed; 24/24 correct on the tennis clips, 23 confident,
  0 confidently wrong.

- Whatever side is resolved for a clip must be used consistently everywhere
  that clip's data is touched later in the pipeline (feature extraction,
  metric computation, and — importantly — choosing which landmark to
  highlight when rendering a named joint like "elbow"). A hardcoded side
  anywhere downstream will silently be wrong for any clip where the true
  working limb differs.

**Everything above fixes basketball's declaration. It does not stop the
NEXT skill from declaring the wrong signal just as confidently and just as
silently** - see GitHub issue #37 and
`docs/decisions/0009-laterality-signal-validation.md`. A per-skill `signal`
choice is only as trustworthy as the evidence behind it, so
`content/skills/basketball-free-throw.json`'s `laterality` block now cites that evidence
(`validatedAgainstFixtures`, `worstMarginRatio`), and
`pipeline/test/lateralityDeclarations.test.ts` re-derives it from real
fixtures (plus their mirror images - `pipeline/src/mirror.ts` - for free,
unlabelled opposite-side coverage) and fails the suite if a declared signal
is wrong on any of them, or if the cited evidence doesn't match what's
actually measured. Run `npm run laterality-report --workspace scripts`
before declaring (or changing) any skill's signal - it prints exactly this
measurement, per candidate signal, instead of making you guess.

---

## 5. Feature extraction (per-frame)

### 5.1 Rules that hold for every skill

- **Every reported measurement comes from world-space landmarks.** No exceptions
  — a number a user sees, or that enters a tolerance band, is world-space.
- **Image-space is permitted only for timing-only signals** — a series used to
  locate *when* something happened (§6) and never reported, never compared
  across clips, never entered into a band. Its camera-dependence is acceptable
  there because a phase index is not a measurement.
- **Prefer ratios for anything with units of length.** A distance divided by
  another distance on the same body is scale-invariant twice over (camera
  distance *and* athlete size), which is what makes it comparable across
  clips and across people. Raw metric distances are only comparable between
  people of the same size.
- **Each metric binds to exactly one phase.** A metric that "is about the whole
  motion" either has no defined frame to be measured at, or is secretly a
  timing metric (see `followThroughHold` below for the shape those take).
- **Each metric declares a visibility group** — the specific joints it needs
  tracked, so §13 can substitute a nearby frame when those joints are not
  confidently tracked at the exact phase frame.

### 5.2 The free throw's features and metrics, as a worked example

Per-frame features, all world-space except where noted:

- **Elbow angle** — shoulder–elbow–wrist angle, working side.
- **Knee angle** — hip–knee–ankle angle, working side.
- **Elbow flare (from vertical)** — angle between the upper-arm vector
  (shoulder→elbow) and the world "up" direction (see §3's sign-convention
  note — this is the single easiest place to introduce a silent, hard-to-spot
  bug in this whole pipeline).
- **Wrist height** — image-space y of the working wrist. This one is
  deliberately kept in image-space per the timing-only exception above: it is
  used only for phase *timing* (§6), never for any metric that gets compared
  across clips or reported as a measurement.

The six contract-level metrics (each tied to a specific phase) are built from
these per-frame features:

| Metric | Phase | Definition |
|---|---|---|
| `elbowAngle` | setup | elbow angle at the setup frame |
| `stanceWidthRatio` | setup | ankle-to-ankle world distance ÷ shoulder-to-shoulder world distance, at the setup frame (a distance ratio, so it's doubly scale-invariant) |
| `kneeBend` | dip | knee angle at the dip frame |
| `elbowFlare` | release | elbow flare at the release frame |
| `releaseElbowExtension` | release | elbow angle at the release frame |
| `followThroughHold` | followThrough | approximate duration (seconds) the wrist stays within a small margin of its release-frame height before dropping below that threshold — a timing metric, not a single-frame angle |

Note the shape of the set, which is what generalizes: **four single-frame joint
angles, one scale-invariant ratio, one duration.** Those three kinds — angle at
a phase, ratio at a phase, hold duration after a phase — have so far been enough
to express everything worth coaching. A skill needing a fourth kind (a velocity,
a path curvature) is a real finding for issue #11.

---

## 6. Key event / phase detection — the highest-risk part of the pipeline

Get this stage right before trusting anything downstream — bad phase detection
on even one contributing clip silently poisons every later stage (aggregation,
diff, feedback) without producing any error or crash.

**The generic structure of a phase set.** Every skill's phases decompose into
three kinds, and the kind determines the strategy:

1. **One anchor phase** — the single most feature-distinctive instant of the
   motion, found as a **global** extremum over the whole clip. Everything else
   is located relative to it. The free throw's anchor is `release`.
2. **Anchored phases** — found by walking backward (or forward) from an
   already-resolved phase to the *nearest* local extremum of a declared signal.
   The free throw's `dip` and `setup` are these.
3. **Derived phases** — not independently detected at all; a fixed offset from
   another phase. The free throw's `followThrough` is this.

Issue #11 names the strategy library these become: `extremum_of_signal`,
`threshold_crossing`, `onset_of_motion`, `hold_after_extremum`. The free throw's
four phases decompose entirely into the first and last of those. A skill needing
a fifth strategy is fine; a skill needing bespoke TypeScript is the signal that
the abstraction is wrong.

**Every anchored phase declares three things: a signal, an anchor, and a
direction.** They are not all the same signal — in the free throw, `dip` walks
backward from `release` on *wrist height*, while `setup` walks backward from
`dip` on *knee angle* (straightest legs = the stable stance right before
dipping). Assuming one signal for the whole skill is a real and easy mistake.

### 6.1 Two approaches that look reasonable and are both wrong

These fail on any skill whose clips contain repetitive pre-motion — dribbling
before a shot, practice swings before a swing, a run-up before a jump.

- **Wrong approach A — global extremum within a fixed window before the next
  known event** (e.g. "the loading phase = the frame with the lowest wrist
  height within the last N frames before release"): fails whenever the source
  clip contains that pre-motion. A dribble bounce can be a more extreme
  wrist-height excursion than the true shot-preparation dip, and if it falls
  inside the fixed window, this approach picks it instead of the real phase —
  silently, with no signal that anything went wrong.
- **Wrong approach B — walk backward from the known point, tracking a
  running best value, and stop once the current value falls more than some
  fixed "prominence" threshold below that running best:** this looks like a
  fix for approach A but has its own subtle bug. If the series dips by
  *less* than the prominence threshold and then rises again to an even more
  extreme value further back in time, this walk re-extends onto that more
  distant, unrelated peak — because the check only ever triggers a *break*,
  it can never "commit" to a peak once descent from it has begun. In
  practice this can walk straight past the correct, nearby phase turnaround
  and land on an earlier, unrelated pre-motion excursion that happens to be
  more extreme.

### 6.2 The correct approach for anchored phases

1. Lightly smooth the relevant series first (a moving average on the order of a
   **9-frame window**, ~0.4s at 24fps) — this removes single-frame jitter
   without erasing the real multi-frame shape of the motion.
   - **Size the window from the two timescales it must separate, and expect to
     need more than you think.** Pose-estimation jitter is 1–2° of knee angle
     over 1–3 frames; a real phase transition is 10–40° over 10–20 frames. This
     guide originally said 5 frames, which was too narrow and caused issue #41:
     on a shooter who holds a stance for ~20 frames, `kneeAngle` is a flat noisy
     plateau, a 1.0° jitter survived smoothing as a "local max", the backward
     walk committed to it immediately, and `setup` collapsed onto `dip` — reading
     the setup elbow at 158.6° (a straight, hanging arm) instead of ~118°.
   - **A prominence/magnitude threshold cannot substitute for a wide enough
     window, and it is worth understanding why.** On `free-throw-right` the
     *correct* setup is only a 1.6° bump on its plateau; on
     `free-throw-right2` the *wrong* setup was a 1.0° bump on its plateau. No
     threshold separates 1.6° from 1.0°. The plateau has to be smoothed flat
     before the reversal search runs, not filtered afterwards.
   - Measured `elbowAngle` SD across the three side-view fixtures, by window:
     5 → 33.1 (broken), 7 → 11.0, 9 → 11.2, 11 → 12.1, 15 → 31.4 (real motion
     smoothed away). Prefer the middle of that stable plateau to its argmin.
2. Walk from the anchor in the declared direction and stop at the nearest
   **confirmed** reversal of the smoothed trend — i.e., the *nearest* local
   extremum. Never allow the walk to re-extend past a confirmed reversal, even
   if a more extreme value exists further along. This is the key difference
   from approach B: commit to the reversal, full stop.
   - **"Confirmed" means more than one frame, and that qualifier is
     load-bearing.** The walk originally stopped at the first non-improving
     step, and because it seeds its answer to the anchor, a single bad
     comparison returned the anchor unchanged — the phase silently collapsed
     onto the phase it was anchored on. Seen in production 2026-09-11 as
     `{"dip":102,"setup":102,...}`.
   - The first comparison is the fragile one: it is the only one involving the
     anchor, and the anchor's smoothed value can never have the same window
     shape as its neighbour's, because the anchor sits at the edge of whatever
     series the smoother is handed. **Two clip shapes invert it, under opposite
     windowing choices** — a plateau running into the anchor (broken by
     smoothing truncated at the anchor, which biases it by a fraction of a
     unit) and a sharp V at the anchor (broken by full-series smoothing, which
     flattens a sharp extremum until it is no longer extreme). So no choice of
     window fixes this; a window only selects which shape gets misplaced.
   - The fix is in the walk, not the window: tolerate **one** consecutive
     non-improving step before accepting the reversal. One frame is the largest
     tolerance that changes no phase index on any of the eleven real clips
     (two moves `free-throw-right`'s setup 78 → 65), and the artifact is one
     frame wide by construction. A tolerated step is never itself the answer —
     the walk steps over a wobble but only ever comes to rest on a frame the
     signal actually climbed to. `REVERSAL_TOLERANCE_FRAMES` in
     `pipeline/src/strategies.ts` carries the measurements.
   - **Verify a change like this against the reference extractions, not the fixtures.** The
     clips in `pipeline/test/fixtures/` came from a different extraction path than the reference
     clips in `pose_extractions`, which are on-device iOS landmarks and noticeably noisier. The
     2026-09-11 tolerance change moved nothing on all eleven fixtures and moved 7 of the 16
     reference clips. `npm run verify-reference-phases --workspace scripts` recomputes them from
     stored landmarks (read-only, no device or re-extraction needed) — run it before and after.
3. Apply this identical procedure for every anchored phase, varying only the
   declared (signal, anchor, direction) triple. In the free throw that is `dip`
   (wrist height, from `release`, backward) and `setup` (knee angle, from `dip`,
   backward) — one implementation, two configurations.

### 6.3 Anchor and derived phases

- **The anchor phase** should be found as the single **global** extremum of its
  declared signal across the *entire* clip — not a local search. For the free
  throw that is the highest physical wrist point (smallest image-space y). This
  is reliable even in clips containing an earlier, lower-magnitude false peak
  (a pump-fake, an early partial raise, a dribble) — the true anchor
  consistently reaches a more extreme value than any such false peak.
  - The property that makes an anchor an anchor is that its extremum is
    **unambiguous and global**. A skill with two structurally identical peaks
    (a double-jump, a two-rep clip) does not have a global-extremum anchor, and
    needs segmentation into single-repetition clips before this stage — that is
    an input problem, not a detector problem.
- **A derived phase should not be independently detected at all** — compute it
  as a small fixed time offset from its parent phase (the free throw uses ~0.3
  seconds after `release`), capped at the clip's last available frame. Trying to
  detect a hold as its own event costs accuracy and buys nothing.

### 6.4 Real form variance you will encounter, and how to handle it

A phase model asserts that every athlete's motion contains every phase. Real
motion does not always cooperate, and this is not a bug in the detector.

The observed free-throw case: some legitimate shooting forms have **no distinct
static dip** separate from the preceding dribble — the shooter dribbles
continuously straight into the jump/shot motion with no held "ball at hip, elbow
bent" pause. When this happens:

- `setup` and `dip` may correctly resolve to the same, or nearly the same,
  frame. This is not a bug — there is no separate event to find.
  - **But it is also what a stalled backward walk looks like, so confirm which
    one you have before shrugging** (issue #41 was the second kind, and read as
    the first for a while). The check is cheap: look at the signal between the
    collapsed frame and the anchor. A genuine no-dip shooter has no local
    extremum there. A stalled walk has an obvious one that smoothing should
    have erased — plus a metric read at the collapsed frame that is wildly out
    of family with the other clips, which is the symptom you will notice first.
- **Superseded 2026-09-15:** this section used to say a `dip` frame showing the
  ball on the floor mid-dribble was "an accurate report" and not to tune it.
  That held only for what the old declaration measured (the wrist's lowest
  point). Rendered against the video on 21 clips, it put `dip` - and `setup` -
  on the dribble for every shooter who bounces the ball first, where
  `kneeBend`, the metric read at `dip`, was measuring standing legs. The skill
  now declares `shot_dip`/`shot_setup` (§6.6): the deepest knee bend inside
  the shot's own rise, and the last straight-legged frame before it. The lesson
  that survives: a phase is defined by what its metrics need to measure, not by
  which signal extremum happened to be convenient.

**The generic version:** when two adjacent phases collapse onto one frame across
several clips, the skill's declared phase set is describing a motion that
athlete doesn't perform — a design question about the declaration, not a bug to
paper over with more heuristic tuning. Flag it upward. The fix, if there is one,
is in the skill's phase declaration (fewer phases, or a declared variant), never
in the shared detector.

### 6.5 What to expect from a correctly working detector

- Phase ordering should always come out in declared order — for the free throw,
  `setup ≤ dip < release < followThrough` (setup and dip can coincide per §6.4,
  but never invert). Adjacent phases may coincide; they may never swap.
- **The anchor phase is consistently the most reliable, sharpest phase to
  detect** — expect it to look visually unambiguous essentially every time (for
  the free throw: full/near-full elbow extension, ball at or leaving the highest
  point). If the anchor ever looks wrong on visual inspection, suspect a
  fundamental issue (bad landmark tracking, wrong laterality resolved) rather
  than the phase logic itself, since this specific phase is otherwise very
  robust. That robustness is exactly why everything else is anchored to it.

---

### 6.6 Whole-motion detectors: `swing.ts`, `stroke.ts`, `shot.ts`

Per-phase strategies chained through `from` anchors held up on curated
fixtures and failed on real footage for three of the four skills, in the same
ways: each link walked from the previous one with a frame-count window, so
one wrong link moved every later phase, and no window serves both a 7-frame
phone swing and a 130-frame slow-motion one. Each of these files finds a
skill's key events together, from the motion that defines it, with walks that
stop on VALUE (degrees, torso lengths, shoulder widths or a fraction of the
clip's own range) so real time and slow motion share every constant. Every
constant's doc comment names the clips it was measured on. All three were
checked by rendering the skeleton on the video frame at each event - see
each file's header for the numbers.

- **Golf, `swing_*` (`swing.ts`):** anchors on the downswing (the fastest drop
  of the hands in the clip); address is the last still, hands-low moment
  before the top; finish is where the pose settles with hands high. Editing
  cuts are split out first. 12 organic phone clips plus the curated fixtures.
- **Tennis, `stroke_*` (`stroke.ts`):** contact is a posture the racket wrist
  passes at the ball, declared per skill (`contactSignal`, plus exactly one of
  `contactAt` or `contactAtFraction`): one-handed backhand, 1.0 shoulder widths
  out along the shoulder line, an absolute level because the cue reads 0.95-1.18
  at the ball on every clip; forehand, 0.35 of the wrist height's own range
  across the forward swing, because the ball sits at 0.36-0.84 torso lengths
  above the hips across eight clips and no absolute level spans that. Candidate
  forward swings are the wrist's rises (bottom to top, `EXTREMUM_TOLERANCE`),
  found independently of the contact cue; contact is then placed inside the
  chosen one. Backswing top and ready are the furthest back and furthest
  forward along the shoulder line (world space, so it follows the torso's
  turn). Every stroke in every uncut stretch is scored and the strongest one
  that includes a ready is chosen. 31 tennis clips.
  - **Measured against the ball (2026-09-16), all eight forehand clips with a
    hand-read impact frame:** the absolute 0.4 height cue was 6 frames early on
    `nadal` (flat swing path - the wrist plateaus at 0.36-0.47 for the twelve
    frames before the ball) and 4 early on `930a917375` (the wrist bumps to
    0.61 at frame 204 and settles back to 0.46 by the ball at 208). Errors were
    [-6, 0, +1, +1, -1, +1, +1, -4]; amplitude-relative they are
    [-3, +2, +1, +1, 0, +1, +3, +2] - every clip within 3 frames.
    `tennisForehandSkill.test.ts` pins all eight. Derivative cues were measured
    and rejected: max wrist speed is 20-32 frames off, "the hand path turns
    upward" 6-15.
  - **Phone footage (2026-09-18, Travis's 15 forehands in `test_vids/forehand`,
    iPhone 4K portrait, 30fps real time).** Contact lands within 1 frame of the
    ball on every clip with a visible ball, but 1 frame EARLY on 4 of 7: a
    real-time amateur swing rises 0.2-0.4 of its whole range per frame, so the
    ball falls between frames at 0.42-1.0 of the rise where the pros sit at
    0.24-0.35. Raising the level was not done: it would move the flat-path
    `nadal` contact several frames late. At 30fps, 1 frame is the resolution
    floor for this cue.
  - **"Across the body" is measured against the shoulder line at the bottom of
    the swing, not each frame's own (`MIN_ACROSS_BODY`).** A forehand carries
    the wrist across largely by turning the trunk; a shoulder line that turns
    with the arm cancels that travel. Phone IMG_1015 swept 3.2 torso lengths
    across the image and read 0.49 shoulder widths along its own turning line,
    under the old 0.5 floor, so its only stroke was refused. Held fixed (two
    extra world signals, `wristForwardOfShoulders` and `shoulderYawWorld`, let
    stroke.ts rotate each frame's wrist onto the bottom-of-swing line): real
    strokes 0.80-2.90, rises that are not strokes 0.00-0.49, floor 0.65.
- **Basketball, `shot_setup`/`shot_dip` (`shot.ts`):** anchored on `release`
  (unchanged); see §6.4.

**A clip that doesn't contain the whole motion is rejected, not guessed.**
`validity.orderedPhases` (golf, both tennis skills) rejects an attempt whose
declared phases don't land on strictly increasing frames as
`incomplete_motion` - each detector collapses a phase it cannot find onto its
neighbour precisely so this gate catches it. Tennis also declares
`validity.facingCamera`: a player filmed from behind is rejected as
`filmed_from_behind` (image shoulder order; the body hides the racket arm at
contact, and a real back-view forehand came out 37 frames early). The shoulder
order is judged over the MOTION - first to last ordered phase
(`motionFrames`) - not the whole clip: phone IMG_1039 is a front-view stroke
followed by the player turning and walking away for two thirds of the clip,
and the whole-clip median refused it as "from behind". The same rule decides
which reference clips feed the band, which is how the front-view Djokovic
clip `forehand-fb823fce9b` stopped being excluded. Golf's
posture metrics declare `measurableWhen` (a phase signal minimum) and are
omitted, not scored, on a rear-view clip where forward bend is invisible.

---

## 7. Multi-clip reference aggregation (tolerance bands)

- **One tolerance band per skill**, aggregated across every reference clip for
  that skill regardless of camera angle (`buildToleranceProfile` in
  `pipeline/src/diff.ts`). Each metric's band is
  `mean ± clamp(K × sampleSD, tolerance, ceiling)`, then clamped to the
  metric's physically possible range. `K = 1.0`. The aggregation math stays
  skill-agnostic: it operates on named metric values and never needs to know
  what they measure.
- **`tolerance` and `ceiling` are declared per skill**, inline on each entry
  in `content/skills/basketball-free-throw.json`'s `metrics[]` (a
  `{ tolerance, ceiling, min, max? }` block per metric — there is no
  separate top-level tolerances map any more). The caller (e.g.
  `scripts/ingestReferencesIOS.ts`) rebuilds a `MetricToleranceProfile` from
  `skill.metrics` and passes it into `pipeline` as a parameter — `pipeline/`
  never reads config from disk. `tolerance` is the
  minimum half-width ("a difference smaller than this is not worth
  coaching"), which is also what a one-clip band falls back to instead of
  collapsing to zero. `ceiling` is the maximum, which stops disagreeing clips
  widening the band without limit. Physical bounds (`min`/`max`) clamp the
  resulting range, so a band can be asymmetric near a boundary — a
  follow-through hold cannot be negative.
- **`confidence` is informational.** A band reads `'low'` when the clips
  disagree past `ceiling`, or when there are fewer than 3 of them. It is
  stored and displayed in `devtools/review`, and deliberately does NOT gate
  coaching. A capped band also means a contributing clip can fall outside the
  band it helped build — that is the cap working, not a bug.

Why not raw `[min, max]`, and how to tune the declared widths as the reference
set grows: `docs/superpowers/specs/2026-08-03-tolerance-band-design.md`.
- **The dominant source of a bad tolerance band is phase-detection error on
  one of the contributing clips, not real biomechanical variation between
  clips.** As a calibration expectation *observed on free-throw footage*: once
  phase detection is working correctly, tolerance-band widths for angle metrics
  computed across a couple of clips should typically land in roughly a 5–15°
  range. A band that comes out dramatically wider than that (multiple times
  wider, e.g. approaching or exceeding 40–50°) is a strong signal to go back and
  visually check phase detection on each contributing clip individually — it is
  very unlikely to reflect genuine technique diversity at that magnitude, and
  much more likely to mean one clip's phase detection landed on the wrong frame
  entirely. Always resolve this by inspecting the individual clips' detected
  phases before touching the aggregation math itself, which is very unlikely to
  be the actual problem.
  - **Re-derive this expectation per skill rather than importing it.** A tightly
    coached, low-variance skill will band narrower; a skill with legitimately
    diverse styles will band wider. What generalizes is the *method* — establish
    the healthy width empirically on clips whose phases you have visually
    verified, then treat departures from it as a phase-detection alarm.
- **Pooling clips from every camera angle into one band inherits the
  back-view laterality ambiguity from §4** — a back/front-view clip whose
  working side was misdetected could inject wrong-limb metrics into the
  shared band with no isolation from side-view clips. See
  docs/ARCHITECTURE.md's "Known limitation" note. `rebuildReferenceBand`
  (`reference-bands/src/rebuildBand.ts`) guards this automatically: it
  re-derives each candidate clip's `resolveLaterality` confidence from its
  own stored landmarks and excludes an unconfident one from the band, the
  same way it excludes a clip by `source`. `CONFIDENCE_MARGIN_RATIO` (§4.2)
  was recalibrated from 1% to 5% against the on-device parity experiment's
  8-clip real corpus - no longer a from-theory starting point - but that's
  still 8 clips, not a large validated set; revisit if a wider one narrows
  the gap between fragile (≤5%) and decisive (13%+) margins. It applies to
  any asymmetric skill, not only to the free throw.

---

## 8. Alignment & diff

- **Required baseline approach:** match phases by label — the anchor frame in a
  new attempt corresponds to the anchor frame in the skill's reference band, and
  likewise for every other declared phase. Since both sequences use the same
  phase-detection procedure driven by the same declaration, this is already a
  valid, sufficient way to produce a per-phase metric diff (the attempt's
  value vs. the reference tolerance band: delta from the band's mean, and
  an in/out-of-band flag). Implement and rely on this first; it does not
  require anything from §9.
- **DTW-based alignment (§9) is an optional enhancement layered on top of
  this baseline, never a replacement for it.** Do not make any part of the
  pipeline depend on DTW succeeding — always have the phase-label match as
  the fallback path, used automatically whenever DTW's own confidence signal
  (§9) is low.

---

## 9. DTW temporal alignment: capabilities and limits

Full dynamic time warping over the per-frame feature series is a genuine,
usable enhancement for two specific purposes: (a) cross-checking or refining
the phase-label matching in §8, and (b) enabling meaningful comparison across
different camera angles. It also has real, specific limits. The guidance
below is detailed enough to implement this correctly on the first pass and
avoid the failure modes described. Everything in it is skill-agnostic — DTW sees
a normalized feature series, not a sport.

### 9.1 What to feed it

- Use a small multivariate feature vector per frame built from the skill's
  **world-space** angle features (§5) — not image-space positions. For the free
  throw that is elbow angle, knee angle, elbow flare. This is the single choice
  that determines whether cross-camera-angle alignment is even possible at all:
  image-space measurements mean fundamentally different things from
  different camera angles, so aligning on them cross-angle is not
  meaningful. World-space angles carry enough view-invariant signal that
  cross-camera-angle alignment genuinely works (see §9.3).
- Normalize each feature dimension (z-score) using combined statistics from
  **both** sequences being aligned, before computing any distance between
  them. Raw angle-degree and ratio-unit features have very different natural
  numeric scales, and an unnormalized distance metric will be dominated
  entirely by whichever feature happens to have the largest raw range.
- Full, unconstrained dynamic-programming alignment (no windowing/banding
  approximation) is computationally trivial at the sequence lengths involved
  here (a few hundred frames per clip at most) — do not add a banding
  constraint for performance reasons at this scale; only consider it if clip
  lengths become an order of magnitude longer than a typical few-second
  attempt.

### 9.2 Where it's reliable

DTW-derived frame correspondence is highly reliable specifically at the most
feature-distinctive moment of the motion — which is, by construction, the
skill's anchor phase (§6). For the free throw that is the release point
(near-full elbow extension, minimal elbow flare). Expect this to hold
consistently, including when aligning across completely different camera angles
(see §9.3) — the anchor-point correspondence should come out essentially exact
regardless of viewing angle, since it's the single most feature-distinctive
moment in the whole motion.

### 9.3 Cross-camera-angle alignment genuinely works (with a caveat)

Aligning a side-view clip against a back-view clip, using only the
world-space angle features above, produces a meaningfully correct
correspondence at the anchor point despite the two clips sharing nothing
in image-space. This is a real, positive validation of using world-space
metrics as the backbone of the whole design — it's not just a theoretical
nicety, it materially enables cross-angle comparison.

**Caveat:** this does *not* extend to resolving the back-view laterality
ambiguity from §4. Running the same alignment against a back-view clip under
each of the two possible working-side assumptions will produce normalized
alignment costs within roughly 2% of each other — too close to be
statistically distinguishable. Do not use DTW's aggregate cost as a way to
decide which limb is the working limb; it is not sensitive enough to answer
that question.

### 9.4 Where it's unreliable, and why

- **Long, low-variance stretches** (repeated dribbling, waiting, standing
  still): many consecutive frames in these stretches look nearly identical in
  feature space, so the "correct" frame-to-frame correspondence there is
  genuinely underdetermined — there may be many equally-low-cost alignments
  through such a stretch, and DTW's particular answer should not be treated as
  more authoritative than an independent phase detector's own pick for the same
  region. Do not be alarmed if DTW's correspondence for pre-anchor phases
  (`setup`/`dip` in the free throw) disagrees substantially (tens of frames)
  with the phase-label match in this kind of stretch — this reflects genuine
  ambiguity in the source motion, not an error in either method. This is
  specifically *not* true of the anchor phase, which is reliable throughout
  (§9.2).
- **Structurally mismatched content is the real failure mode to design
  around.** Classic DTW has no mechanism to represent "this stretch of frames
  in one sequence simply has no counterpart in the other" — it can only
  stretch or compress existing correspondences, never skip content outright.
  If one clip contains an entire extra sub-motion the other lacks (an extra
  dribble, a practice swing, a much longer post-motion tail), every frame must
  still be mapped to *something*, which produces a **many-to-one degenerate
  collapse**: several genuinely distinct frames in the longer/extra-content
  sequence all end up mapped onto essentially one single frame in the other
  sequence. This is a real, reproducible failure mode you should expect to see
  whenever the two aligned clips differ in motion content, not just tempo.

### 9.5 Use the aggregate alignment cost as a trust gate

Track the total DTW alignment cost, normalized by path length (using the
z-score-normalized world-space features from §9.1). As a calibration
expectation: a well-matched pair of sequences (same or different camera
angles, but the same underlying kind of motion) should land with a
normalized cost in the neighborhood of 1.0. A structurally mismatched pair
(§9.4) can push this up to roughly 1.4 or higher — a clearly elevated value
relative to the well-matched baseline. Because the features are z-scored
against the pair itself, these figures are about as skill-portable as any
number in this document — but re-check the well-matched baseline on the first
clips of a new skill rather than assuming it.

**Recommended use:** treat this normalized cost as a cheap, automatic trust
gate rather than trying to fix the underlying alignment. Below a threshold
in the well-matched neighborhood, DTW-refined correspondences can reasonably
be used to cross-check or supplement the phase-label match from §8. Above
it, discard the DTW correspondence for that pair and fall back to plain
phase-label matching only — and treat the elevated cost itself as a signal
worth surfacing (it likely means the two motions differ in kind, e.g.
different techniques, not just in speed).

### 9.6 Bottom line

Build DTW, if at all, as a bounded enhancement: world-space features,
z-score normalized, full DP (no banding needed at this scale), trusted near
the anchor phase and in the aggregate-cost-gated case, and explicitly not
trusted during long low-variance stretches or whenever the aggregate cost
signals a structural mismatch. Never let anything critical depend on it —
phase-label matching (§8) must always work standalone.

---

## 10. Feedback generation

- Use a **text-only** language-model call, grounded strictly in the computed
  numeric diffs from §8 — do not send key-frame still images to this call.
  The stills remain useful for the human-facing comparison UI, just not as
  input to the coaching model. Rationale: once exact geometry is already
  computed, sending pixels back into a vision-capable model adds latency and
  cost while introducing a real risk that the model re-derives (and
  potentially states a number that contradicts) a value that's already known
  precisely — strictly worse on every axis for any skill whose declared metrics
  fully describe what matters. **That last clause is the condition to check per
  skill:** if a skill's coaching depends on something the metrics genuinely do
  not capture, the answer is to declare the missing metric, not to reach for
  pixels.
- The skill's declared coaching assets are what make this call
  skill-specific — the cue instructions, and the drill catalog whose entries are
  keyed by metric name (`fixes: ["elbowFlare", ...]` in
  `content/skills/basketball-free-throw.json`).
  The call itself takes diffs plus assets and is otherwise identical for every
  skill.
- The model's structured output should include a single **priority joint**
  per phase — the one joint its coaching text for that phase is actually
  about (or an explicit "no flaw" value when the phase is within the
  reference band). This is what lets the rendering stage (§11) mark the same
  joint the text is talking about, so the visual and verbal feedback are
  never pointing at two different things.
- Always implement a fully deterministic, threshold-based fallback path that
  needs no external API call at all, and make sure everything downstream
  treats fallback output the same shape as model-generated output — with the
  one difference that fallback output should carry no priority-joint pick
  (there is no model judgment behind it to visually anchor), so the
  rendering stage should skip the flaw-callout step entirely for fallback
  output rather than guessing.

---

## 11. Rendering (annotated guidance)

- Skeleton drawing and flaw-callout drawing are both pure, deterministic
  coordinate math against already-known landmark positions — this is not a
  model task and should not be architected as one. The skeleton topology comes
  from the estimator (§3), so the base overlay is identical for every body
  skill. That math lives in exactly one place, `pipeline/src/overlay.ts`'s
  `buildOverlayPlan`, consumed by two dumb rasterizers (one on a Mac for
  reference clips, one on the phone for attempts) that decide no geometry of
  their own — see [ADR 0018](decisions/0018-on-device-overlay-rendering.md)
  for why, and for the deliberate all-strokes-then-all-dots draw order.
- **Sequencing matters:** the priority-joint pick (§10) is only available
  *after* feedback generation completes, which itself depends on the diffs
  from §8, which depend on phase detection (§6) and reference aggregation
  (§7) having already run. Structure rendering in two passes: render the
  base skeleton overlay as soon as pose extraction is done (this does not
  need to wait on anything else), and only burn the flaw-callout marker onto
  the relevant key-frame stills after feedback generation has produced its
  priority-joint picks. Do not try to render flaw callouts earlier — the
  information they depend on doesn't exist yet at that point in the pipeline.
- When drawing a callout for a named joint (e.g. "elbow"), select the
  correct left/right landmark using the same laterality resolved for that clip
  in §4 — do not hardcode a side here, or it will be wrong for any clip whose
  working side differs from whatever was assumed. For a `bilateral_symmetric`
  skill the callout marks *both* sides, since the asymmetry between them is the
  finding.
- **A third mark exists on the results card, and it is not a third render pass.**
  The reference still's flaw ring — the same `priorityJoint`, mirrored onto the
  *reference* clip's still so the eye lands on the same landmark in both images —
  is drawn client-side in React, as a positioned view over the already-rendered
  reference PNG, not burned into a new raster. `GET /v1/skills/:id/reference-frames`
  serves that clip's key-frame landmarks (already normalized 0..1, per §2), and a
  pure projection function, `projectLandmark(normalized, containerSize,
  imageAspect)`, places the ring inside the same letterboxed `contentFit="contain"`
  box the still renders in. This is deliberate, not an oversight: the reference
  still is one pre-rendered PNG shared by every attempt of a skill, so
  re-rasterizing it per attempt would mean a second render pass, a second upload,
  and a per-attempt copy of an asset that is supposed to be shared. The athlete's
  own still still gets its ring burned in by `buildOverlayPlan` as before — only
  the reference side moved to the client. Full design:
  `docs/superpowers/specs/2026-09-10-per-phase-coaching-design.md` § 4.

---

## 12. General debugging principles that apply across every stage above

- **When a computed statistic looks implausible** (an unexpectedly wide
  tolerance band, every metric flagged as out-of-band, a phase-detection
  result that seems too early/late), **visually inspect the actual annotated
  frame(s) at the specific indices in question before doing anything else.**
  Non-obvious bugs in a pipeline like this are reliably caught by rendering
  the frame and looking at it, not by reasoning about the numbers in the
  abstract. Treat "render it and look" as the default first debugging step
  for this entire pipeline, not a last resort.
- **Verify coordinate-system and sign-convention assumptions empirically**
  against one known real frame before trusting them in a formula (see §3,
  §5's elbow-flare note). A wrong sign convention does not crash — it
  silently produces a plausible, wrong number, which is far more expensive
  to catch later than a crash would be.
- **Deliberately validate against at least one awkward/mismatched clip, not
  only clips expected to behave well** — a technique variant that lacks one of
  the declared phases (§6.4), a back-view clip for the laterality check (§4), a
  deliberately-mismatched pair for the DTW trust gate (§9.4/§9.5). The
  easy, already-working cases will not surface the failure modes described
  throughout this guide; only an adversarial case will. Build this kind of
  check into your own validation before considering any stage above "done."
- **When adding a new skill, distrust the first clean run.** The failure modes
  above are silent by nature, and a new skill exercises the parts of §4 and §6
  that no existing test covers. Visually verify the detected phases on every
  reference clip of a new skill before its band is allowed to exist — a wrong
  band is indistinguishable from a right one by inspection of the numbers alone.

## 13. Robustness for unpredictable user video

Everything above was validated against curated reference clips: full body in
frame, good lighting, one clean attempt. A live user attempt has none of those
guarantees. `analyzeAttempt` (`pipeline/src/analyzeAttempt.ts`) wires in two
robustness layers, in the order they run. Both are generic in structure; their
current thresholds and signals are free-throw-specific and would be declared
per-skill under issue #11.

1. **Attempt-validity gate — `checkAttemptValidity(frames, side)`, run
   BEFORE phase detection.** Rejects degenerate input (empty clip, no person,
   person only intermittently detected, no motion of the shape the skill
   expects) with an actionable, user-safe message instead of letting
   `detectPhases` / `computePhaseMetrics` return confident nonsense. Before
   any skill-specific motion check, two fully generic sub-checks reject a
   clip whose ORIENTATION is wrong, independent of which skill it is: one
   rejects a tracked body (shoulders/hips/ankles/wrists) that is wider than
   tall by more than a wide margin (sideways footage - a real, confirmed
   failure mode where a clip's rotation is baked into the pixels with no
   container metadata to correct it; `app/modules/pose-extractor`'s
   `FrameRotator` already handles the metadata case, reachable from a
   library-picked video re-encoded outside the app, not just a live
   capture); the other rejects a clip whose shoulders sit BELOW its hips
   below its ankles on a majority of frames (upside down - same bounding-box
   aspect ratio as upright, invisible to the first check). Both thresholds
   are set from real data across all three shipped skills, not guessed -
   see `pipeline/src/validity.ts`'s `MIN_BODY_ASPECT_RATIO` and
   `isUprightFrame` doc comments for the exact numbers. For the free throw
   the SKILL-SPECIFIC motion check is
   wrist travel, measured as a fraction of the athlete's own image-space
   body height (shoulder→ankle), so it's scale/framing-invariant — near and
   far athletes produce comparable numbers. **That normalization is the part
   that generalizes**: express any motion threshold as a fraction of the
   athlete's own body, never in pixels. Thresholds are deliberately loose:
   the goal is to reject clearly-not-this-skill input, NOT to judge quality
   (that's the metrics' job). A follow-up check,
   `checkReleaseIsRaise(features, setup, release)`, runs AFTER phase detection to
   confirm the detected anchor is actually higher than setup (catches wrist
   travel that came from bending down rather than shooting up) — the generic
   form is "confirm the anchor moved in the direction the skill's motion
   requires," which every skill needs and each expresses differently.

2. **Per-metric visibility gating — in `computePhaseMetrics`.** `detected`
   only means the model found *a* pose in a frame; it says nothing about
   whether the *specific* joints a given metric needs were confidently
   tracked. Each metric carries a visibility group
   (`armVisibility`/`legVisibility`/`stanceVisibility` on `FrameFeatures`)
   and, when the exact phase frame's relevant joints are below the confidence
   threshold, searches a small window (±3 frames) for the nearest
   well-tracked frame — falling back to the best-available frame rather than
   failing. Independent metrics at the same nominal phase can resolve to
   different source frames (e.g. elbow angle substitutes forward past a
   motion-blurred anchor frame while stance width keeps the original frame).
   Reference clips rarely trip this; user footage (occlusion, motion blur at
   the fastest point of the motion, poor lighting) trips it constantly. The
   groups are per-skill (they follow the declared joint chains); the
   search-and-substitute logic is not.

Two further tools exist and are fully tested, but are **not** wired into
`analyzeAttempt`'s main path today - they're available for whoever needs
them (e.g. a future QA/diagnostic pass), not load-bearing for the diff
itself:

- **`computeCameraOrientation(frames)` / `orientationToYawDegrees(...)`**
  (`pipeline/src/cameraAngle.ts`) - infers the viewing angle from the
  athlete's own world-space shoulder line projected onto the horizontal
  (x-z) plane: a frontal/back view spreads the shoulders along x, a side
  view spreads them in depth (z). Skill-agnostic — it reads only the torso.
  Verified on real data: `back` and `right` free-throw reference clips come out
  ~perpendicular (cosine similarity ≈ -0.04). Persisted per extraction as
  descriptive metadata (`canonical_yaw_degrees` in `pose_extractions`) - see
  docs/ARCHITECTURE.md's "Known limitation" for why this does NOT resolve
  back-view laterality ambiguity (§4), and is no longer used to route an attempt
  to a specific subset of reference data (there's one tolerance profile per
  skill now, not one per camera angle).

- **DTW alignment — `dtwAlign`, `isDtwAlignmentTrustworthy`,
  `DTW_TRUST_THRESHOLD`** (`pipeline/src/dtw.ts`). Matters more for user
  video than reference clips specifically because a live attempt can
  contain a different amount of pre/post-motion (extra dribbling, hesitation,
  walking into frame) than whatever it's compared against - exactly the
  structural-mismatch case DTW handles worst (§9.4). Available as a standalone
  cross-check a caller can run against any two feature series; phase-label
  matching (§8, what `analyzeAttempt` actually uses) never depends on it
  succeeding.

**Both wired-in layers are unit-tested** (`npm test --workspace pipeline`),
including real-captured-landmark regression anchors so an accuracy
regression in phase detection or the validity gate fails a test rather than
silently shipping. When adding a new robustness heuristic, add both a
synthetic test (fast, isolates the logic) and, where possible, a
real-clip assertion (catches the gap between "works on made-up numbers" and
"works on real MediaPipe output"). **A new skill needs its own real-clip
fixture** — the existing free-throw fixtures cannot catch a regression in a
motion they do not contain.

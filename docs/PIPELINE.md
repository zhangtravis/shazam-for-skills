# Analysis Pipeline Implementation Guide

**Purpose of this document:** a complete, standalone implementation guide for the
pose-analysis pipeline (pose extraction → feature extraction → phase detection →
multi-clip reference aggregation → alignment/diff → feedback generation →
rendering) for the basketball free-throw skill. It is written so that an
implementer can follow it directly and reach a correct, working pipeline without
re-deriving anything that has already been worked out here. Every directive below
exists because the naive/obvious approach was tried conceptually and found to
fail in a specific, characteristic way — the failure mode is described alongside
the correct approach so you can recognize it immediately if you drift toward it.

No source code is included here. Everything below is architectural and
procedural: what to do, what not to do, why, and what numbers to expect from a
correctly working implementation so you can tell early if something is off.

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
- Run the Pose Landmarker in **VIDEO** running mode (not IMAGE mode) when
  processing a clip frame-by-frame — VIDEO mode takes a monotonically
  increasing per-frame timestamp and gives temporally-consistent tracking;
  IMAGE mode treats every frame as an independent, unrelated image.
- Supabase note: the private storage bucket holding reference clips is named
  generically (something like `reference-videos`); the skill identifier
  (e.g. `basketball-free-throw`) is a **path prefix inside that bucket**, not
  the bucket's own name. Confirm the actual bucket name by listing buckets
  rather than assuming the skill slug is the bucket name — this is an easy,
  completely silent wrong assumption (you'll get a 404 "bucket not found," not
  a permissions error, if you guess wrong). Buckets are private — you need a
  service/secret key, not a public/anon key, to list or download.

---

## 2. Pose extraction (detector + landmark model)

- For every frame, request **both** coordinate spaces the Pose Landmarker
  provides:
  - Image-space landmarks (normalized 0–1 relative to the frame) — use these
    **only** for placing rendered overlays on top of the original video pixels.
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

---

## 3. Coordinate systems & landmark reference

- **Sign-convention trap (important, easy to get backwards silently):**
  MediaPipe's world-space landmarks use a **y-down** convention, the same as
  image space — a *smaller* (more negative) y value is *higher up* physically,
  not larger. This is not the "y increases upward" convention many 3D graphics
  contexts default to. Any formula that needs an "up" reference vector must
  use the direction of decreasing y, not increasing y. Do not assume either
  direction — verify empirically against one known frame where an arm is
  clearly raised overhead (the wrist's y value should be the smallest/most
  negative of the arm's joints in that frame) before trusting any angle
  formula that depends on "up." Getting this backwards does not crash
  anything — it silently produces a plausible-looking but wrong number (e.g.
  a "flare from vertical" angle that is off by roughly 180° minus the true
  value), which is much harder to catch later than a crash would be.
- **Landmark indices needed for this skill** (standard MediaPipe Pose
  33-point topology; left/right pairs given as `(left, right)`):
  shoulder `(11, 12)`, elbow `(13, 14)`, wrist `(15, 16)`, hip `(23, 24)`,
  knee `(25, 26)`, ankle `(27, 28)`. These are fixed, standard, publicly
  documented indices — do not re-derive them, and do not assume a different
  ordering.
- Generic three-point joint-angle formula (e.g. elbow angle from
  shoulder–elbow–wrist, knee angle from hip–knee–ankle): the angle at the
  middle point formed by the two rays to the outer points, computed via the
  standard vector dot-product/arccosine relationship, using world-space
  coordinates for all three points.

---

## 4. Canonicalization, then laterality (left/right) determination

Two stages, in this order, both running on world landmarks before any
feature is computed - `pipeline/src/canonicalize.ts` and
`pipeline/src/laterality.ts`. See `docs/decisions/0005-canonicalization.md`
and `docs/decisions/0003-laterality-model.md` for the full decisions; this
section is the implementation-level detail.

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
production skill config (`content/skills.json`) uses `signal: 'excursion'`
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
`CONFIDENCE_MARGIN_RATIO = 0.01` - a starting point calibrated against one
0.5%-margin real clip and a couple of 2-3%-margin real clips, not derived
from theory). `checkLateralityConfidence` in `validity.ts` turns
`confident: false` into a hard failure for a live attempt (`analyzeAttempt`
rejects with `ambiguous_laterality`, AFTER the gross degenerate-input
checks in `checkAttemptValidity` so a genuinely empty/no-person clip still
reports the more specific `no_frames`/`low_detection_rate`/`no_person`
reason - see `analyzeAttempt.ts`'s stage doc comment). For a curated
reference clip there's no live user to re-prompt, so
`extractReferencePoses.ts` instead excludes an unconfident clip's metrics
from the pooled tolerance profile (still writes its `pose_extractions` row
- that's raw history, useful regardless of confidence - just doesn't let it
define the band). Treat a resolved side on a back/front-view clip as
lower-confidence than on a side-view clip on principle, but check
`confident`/`marginRatio` directly rather than eyeballing camera angle -
some back-view clips still clear the bar (see `laterality.ts` test fixtures
for measured examples of both).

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
`content/skills.json`'s `laterality` block now cites that evidence
(`validatedAgainstFixtures`, `worstMarginRatio`), and
`pipeline/test/lateralityDeclarations.test.ts` re-derives it from real
fixtures (plus their mirror images - `pipeline/src/mirror.ts` - for free,
unlabelled opposite-side coverage) and fails the suite if a declared signal
is wrong on any of them, or if the cited evidence doesn't match what's
actually measured. Run `npm run laterality-report --workspace scripts`
before declaring (or changing) any skill's signal - it prints exactly this
measurement, per candidate signal, instead of making you guess.

---

## 5. Feature extraction (per-frame, world-space only)

Compute these per frame, all from world-space landmarks except where noted:

- **Elbow angle** — shoulder–elbow–wrist angle, shooting side.
- **Knee angle** — hip–knee–ankle angle, shooting side.
- **Elbow flare (from vertical)** — angle between the upper-arm vector
  (shoulder→elbow) and the world "up" direction (see §3's sign-convention
  note — this is the single easiest place to introduce a silent, hard-to-spot
  bug in this whole pipeline).
- **Wrist height** — image-space y of the shooting wrist. This one is
  deliberately kept in image-space rather than world-space: it is used only
  for phase *timing* (§6), never for any metric that gets compared across
  clips or reported as a measurement, so its camera-dependence is acceptable
  there and not elsewhere.

The six contract-level metrics (each tied to a specific phase) are built from
these per-frame features:

| Metric | Phase | Definition |
|---|---|---|
| `elbow_angle` | setup | elbow angle at the setup frame |
| `stance_width_ratio` | setup | ankle-to-ankle world distance ÷ shoulder-to-shoulder world distance, at the setup frame (a distance ratio, so it's doubly scale-invariant) |
| `knee_bend` | dip | knee angle at the dip frame |
| `elbow_flare` | release | elbow flare at the release frame |
| `release_elbow_extension` | release | elbow angle at the release frame |
| `follow_through_hold` | follow_through | approximate duration (seconds) the wrist stays within a small margin of its release-frame height before dropping below that threshold — a timing metric, not a single-frame angle |

---

## 6. Key event / phase detection — the highest-risk part of the pipeline

The four phases are `setup`, `dip`, `release`, `follow_through`. Get this
stage right before trusting anything downstream — bad phase detection on even
one contributing clip silently poisons every later stage (aggregation, diff,
feedback) without producing any error or crash.

### 6.1 Two approaches that look reasonable and are both wrong

- **Wrong approach A — global extremum within a fixed window before the next
  known event** (e.g. "dip = the frame with the lowest wrist height within
  the last N frames before release"): fails whenever the source clip contains
  pre-shot dribbling. A dribble bounce can be a more extreme wrist-height
  excursion than the true shot-preparation dip, and if it falls inside the
  fixed window, this approach picks it instead of the real phase — silently,
  with no signal that anything went wrong.
- **Wrong approach B — walk backward from the known point, tracking a
  running best value, and stop once the current value falls more than some
  fixed "prominence" threshold below that running best:** this looks like a
  fix for approach A but has its own subtle bug. If the series dips by
  *less* than the prominence threshold and then rises again to an even more
  extreme value further back in time, this walk re-extends onto that more
  distant, unrelated peak — because the check only ever triggers a *break*,
  it can never "commit" to a peak once descent from it has begun. In
  practice this can walk straight past the correct, nearby phase turnaround
  and land on an earlier, unrelated dribble bounce that happens to be more
  extreme.

### 6.2 The correct approach

1. Lightly smooth the relevant series first (a small moving average, on the
   order of a 5-frame window, is enough) — this removes single-frame jitter
   without erasing the real multi-frame shape of the motion.
2. Walk backward from the known reference point and stop at the **first**
   frame where the smoothed trend reverses direction — i.e., the *nearest*
   local extremum. Never allow the walk to re-extend past a confirmed
   reversal, even if a more extreme value exists further back. This is the
   key difference from approach B: commit to the first reversal, full stop.
3. Apply this same "nearest local extremum, strict first-reversal stop"
   procedure for both dip (walking backward from release) and setup (walking
   backward from dip).

### 6.3 Detecting `release` and `follow_through` specifically

- `release` should be found as the single **global** extremum of wrist height
  across the *entire* clip (highest physical wrist point = smallest
  image-space y), not a local search. This is reliable even in clips
  containing an earlier, lower-magnitude false peak (a pump-fake, an early
  partial raise, a dribble) — the true release consistently reaches a higher
  point than any such false peak precedes it with.
- `follow_through` should not be independently detected at all — compute it
  as a small fixed time offset (on the order of 0.3 seconds) after the
  release frame, capped at the clip's last available frame.

### 6.4 A real form-variance case you will encounter, and how to handle it

Some legitimate shooting forms have **no distinct static dip** separate from
the preceding dribble — the shooter dribbles continuously straight into the
jump/shot motion with no held "ball at hip, elbow bent" pause. When this
happens:

- `setup` and `dip` may correctly resolve to the same, or nearly the same,
  frame. This is not a bug — there is no separate event to find.
- The resolved `dip` frame may show the ball near floor height (mid-dribble)
  rather than at hip/chest height. This is also not a bug in the detector —
  it is an accurate report of where the wrist's lowest point actually
  occurred for that shooter's real motion.
- **Do not** try to further tune the heuristic to force a hip-height dip to
  appear where the shooter's real motion doesn't have one. This is a genuine
  product-level open question (does the system's phase model assume every
  shooter has a static hold-then-dip? should continuous-motion shooters be
  detected and handled as a distinct case?) — treat it as a design decision
  to flag upward, not a bug to silently paper over with more heuristic
  tuning.

### 6.5 What to expect from a correctly working detector

- Phase ordering should always come out `setup ≤ dip < release < follow_through`
  (setup and dip can coincide per §6.4, but never invert).
- `release` is consistently the most reliable, sharpest phase to detect —
  expect it to look visually unambiguous (full/near-full elbow extension,
  ball at or leaving the highest point) essentially every time. If `release`
  ever looks wrong on visual inspection, suspect a fundamental issue (bad
  landmark tracking, wrong shooting side selected) rather than the phase
  logic itself, since this specific phase is otherwise very robust.

---

## 7. Multi-clip reference aggregation (tolerance bands)

- **One tolerance band per skill**, aggregated across every reference clip
  for that skill regardless of camera angle (`buildToleranceProfile` in
  `pipeline/src/diff.ts`; see docs/ARCHITECTURE.md's "Data model" for the
  `reference_bands` table this feeds). Aggregate every metric across all
  contributing clips into a mean and a `[min, max]` range, rather than
  treating any single clip's numbers as ground truth.
- **Degenerate single-clip case:** a band backed by only one clip
  necessarily produces a zero-width band (`min == max == mean`). Handle this
  without dividing by zero or erroring, but be aware of the consequence: a
  zero-width band will flag essentially *any* deviation as "out of band."
  Seeing every metric flagged for an attempt compared against a single-clip
  band is an expected degenerate outcome, not evidence of a uniformly bad
  attempt — do not over-interpret it.
- **The dominant source of a bad tolerance band is phase-detection error on
  one of the contributing clips, not real biomechanical variation between
  clips.** As a calibration expectation: once phase detection is working
  correctly, tolerance-band widths for angle metrics computed across a
  couple of clips should typically land in roughly a 5–15° range. A band
  that comes out dramatically wider than that (multiple times wider, e.g.
  approaching or exceeding 40–50°) is a strong signal to go back and
  visually check phase detection on each contributing clip individually —
  it is very unlikely to reflect genuine shooting-form diversity at that
  magnitude, and much more likely to mean one clip's phase detection landed
  on the wrong frame entirely. Always resolve this by inspecting the
  individual clips' detected phases before touching the aggregation math
  itself, which is very unlikely to be the actual problem.
- **Pooling clips from every camera angle into one band inherits the
  back-view shooting-side ambiguity from §4** - a back/front-view clip whose
  shooting side was misdetected injects wrong-arm metrics into the shared
  band with no isolation from side-view clips. See docs/ARCHITECTURE.md's
  "Known limitation" note. There is currently no automatic filtering or
  correction for this; it's an open risk to weigh when adding new reference
  clips from back/front angles specifically.

---

## 8. Alignment & diff

- **Required baseline approach:** match phases by label — the `release`
  frame in a new attempt corresponds to the `release` frame in the
  skill's reference band, and likewise for the other three phases. Since
  both sequences use the same phase-detection procedure, this is already a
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
avoid the failure modes described.

### 9.1 What to feed it

- Use a small multivariate feature vector per frame built from the
  **world-space** angle features in §5 (elbow angle, knee angle, elbow
  flare) — not image-space positions. This is the single choice that
  determines whether cross-camera-angle alignment is even possible at all:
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
feature-distinctive moment of the motion — the release point (near-full
elbow extension, minimal elbow flare). Expect this to hold consistently,
including when aligning across completely different camera angles (see
§9.3) — the release-point correspondence should come out essentially exact
regardless of viewing angle, since it's the single most feature-distinctive
moment in the whole motion.

### 9.3 Cross-camera-angle alignment genuinely works (with a caveat)

Aligning a side-view clip against a back-view clip, using only the
world-space angle features above, produces a meaningfully correct
correspondence at the release point despite the two clips sharing nothing
in image-space. This is a real, positive validation of using world-space
metrics as the backbone of the whole design — it's not just a theoretical
nicety, it materially enables cross-angle comparison.

**Caveat:** this does *not* extend to resolving the back-view shooting-side
ambiguity from §4. Running the same alignment against a back-view clip under
each of the two possible shooting-side assumptions will produce normalized
alignment costs within roughly 2% of each other — too close to be
statistically distinguishable. Do not use DTW's aggregate cost as a way to
decide which arm is the shooting arm; it is not sensitive enough to answer
that question.

### 9.4 Where it's unreliable, and why

- **Long, low-variance stretches** (repeated dribbling, standing still): many
  consecutive frames in these stretches look nearly identical in feature
  space, so the "correct" frame-to-frame correspondence there is genuinely
  underdetermined — there may be many equally-low-cost alignments through
  such a stretch, and DTW's particular answer should not be treated as more
  authoritative than an independent phase detector's own pick for the same
  region. Do not be alarmed if DTW's correspondence for `setup`/`dip`
  disagrees substantially (tens of frames) with the phase-label match in
  this kind of stretch — this reflects genuine ambiguity in the source
  motion, not an error in either method. This is specifically *not* true of
  `release`, which is reliable throughout (§9.2).
- **Structurally mismatched content is the real failure mode to design
  around.** Classic DTW has no mechanism to represent "this stretch of frames
  in one sequence simply has no counterpart in the other" — it can only
  stretch or compress existing correspondences, never skip content outright.
  If one clip contains an entire extra sub-motion the other lacks (an extra
  dribble the other clip doesn't have, or a much longer post-shot tail),
  every frame must still be mapped to *something*, which produces a
  **many-to-one degenerate collapse**: several genuinely distinct frames in
  the longer/extra-content sequence all end up mapped onto essentially one
  single frame in the other sequence. This is a real, reproducible failure
  mode you should expect to see whenever the two aligned clips differ in
  motion content, not just tempo.

### 9.5 Use the aggregate alignment cost as a trust gate

Track the total DTW alignment cost, normalized by path length (using the
z-score-normalized world-space features from §9.1). As a calibration
expectation: a well-matched pair of sequences (same or different camera
angles, but the same underlying kind of motion) should land with a
normalized cost in the neighborhood of 1.0. A structurally mismatched pair
(§9.4) can push this up to roughly 1.4 or higher — a clearly elevated value
relative to the well-matched baseline.

**Recommended use:** treat this normalized cost as a cheap, automatic trust
gate rather than trying to fix the underlying alignment. Below a threshold
in the well-matched neighborhood, DTW-refined correspondences can reasonably
be used to cross-check or supplement the phase-label match from §8. Above
it, discard the DTW correspondence for that pair and fall back to plain
phase-label matching only — and treat the elevated cost itself as a signal
worth surfacing (it likely means the two motions differ in kind, e.g.
different shooting styles, not just in speed).

### 9.6 Bottom line

Build DTW, if at all, as a bounded enhancement: world-space features,
z-score normalized, full DP (no banding needed at this scale), trusted near
`release` and in the aggregate-cost-gated case, and explicitly not trusted
during long low-variance stretches or whenever the aggregate cost signals a
structural mismatch. Never let anything critical depend on it — phase-label
matching (§8) must always work standalone.

---

## 10. Feedback generation

- Use a **text-only** language-model call, grounded strictly in the computed
  numeric diffs from §8 — do not send key-frame still images to this call.
  The stills remain useful for the human-facing comparison UI, just not as
  input to the coaching model. Rationale: once exact geometry is already
  computed, sending pixels back into a vision-capable model adds latency and
  cost while introducing a real risk that the model re-derives (and
  potentially states a number that contradicts) a value that's already known
  precisely — strictly worse on every axis for a skill where the metrics
  fully describe what matters.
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
  model task and should not be architected as one.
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
  correct left/right landmark using the same shooting-side determination
  established for that clip in §4 — do not hardcode a side here, or it will
  be wrong for any clip whose shooting side differs from whatever was
  assumed.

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
  only clips expected to behave well** — a shooting style with no static
  dip (§6.4), a back-view clip for the side-ambiguity check (§4), a
  deliberately-mismatched pair for the DTW trust gate (§9.4/§9.5). The
  easy, already-working cases will not surface the failure modes described
  throughout this guide; only an adversarial case will. Build this kind of
  check into your own validation before considering any stage above "done."

## 13. Robustness for unpredictable user video

Everything above was validated against curated reference clips: full body in
frame, good lighting, one clean shot. A live user attempt has none of those
guarantees. `analyzeAttempt` (`pipeline/src/analyzeAttempt.ts`) wires in two
robustness layers, in the order they run:

1. **Attempt-validity gate — `checkAttemptValidity(frames, side)`, run
   BEFORE phase detection.** Rejects degenerate input (empty clip, no person,
   person only intermittently detected, no shot-shaped wrist motion) with an
   actionable, user-safe message instead of letting `detectPhases` /
   `computePhaseMetrics` return confident nonsense. The wrist-travel check is
   measured as a fraction of the shooter's own image-space body height
   (shoulder→ankle), so it's scale/framing-invariant — near and far shooters
   produce comparable numbers. Thresholds are deliberately loose: the goal is
   to reject clearly-not-a-shot input, NOT to judge shot quality (that's the
   metrics' job). A follow-up check, `checkReleaseIsRaise(features, setup,
   release)`, runs AFTER phase detection to confirm the detected release is
   actually higher than setup (catches wrist travel that came from bending
   down rather than shooting up).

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
   motion-blurred release while stance width keeps the original frame).
   Reference clips rarely trip this; user footage (occlusion, motion blur at
   release, poor lighting) trips it constantly.

Two further tools exist and are fully tested, but are **not** wired into
`analyzeAttempt`'s main path today - they're available for whoever needs
them (e.g. a future QA/diagnostic pass), not load-bearing for the diff
itself:

- **`computeCameraOrientation(frames)` / `orientationToYawDegrees(...)`**
  (`pipeline/src/cameraAngle.ts`) - infers the viewing angle from the
  shooter's own world-space shoulder line projected onto the horizontal
  (x-z) plane: a frontal/back view spreads the shoulders along x, a side
  view spreads them in depth (z). Verified on real data: `back` and `right`
  reference clips come out ~perpendicular (cosine similarity ≈ -0.04).
  Persisted per extraction as descriptive metadata (`canonical_yaw_degrees`
  in `pose_extractions`) - see docs/ARCHITECTURE.md's "Known limitation" for
  why this does NOT resolve back-view shooting-side ambiguity (§4), and is
  no longer used to route an attempt to a specific subset of reference data
  (there's one tolerance profile per skill now, not one per camera angle).

- **DTW alignment — `dtwAlign`, `isDtwAlignmentTrustworthy`,
  `DTW_TRUST_THRESHOLD`** (`pipeline/src/dtw.ts`). Matters more for user
  video than reference clips specifically because a live attempt can
  contain a different amount of pre/post-shot motion (extra dribbling,
  hesitation, walking into frame) than whatever it's compared against -
  exactly the structural-mismatch case DTW handles worst (§9.4). Available
  as a standalone cross-check a caller can run against any two feature
  series; phase-label matching (§8, what `analyzeAttempt` actually uses)
  never depends on it succeeding.

**Both wired-in layers are unit-tested** (`npm test --workspace pipeline`),
including real-captured-landmark regression anchors so an accuracy
regression in phase detection or the validity gate fails a test rather than
silently shipping. When adding a new robustness heuristic, add both a
synthetic test (fast, isolates the logic) and, where possible, a
real-clip assertion (catches the gap between "works on made-up numbers" and
"works on real MediaPipe output").

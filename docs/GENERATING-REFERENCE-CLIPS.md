# Generating reference clips in Google Flow

The v1 path for reference data: generate clips by hand at
[labs.google/flow](https://labs.google/flow), free, and drop them in an inbox folder.
No Veo API billing needed — the pipeline consumes mp4 files from a directory and cannot
tell how they arrived.

**Read [ADR 0011](decisions/0011-ship-reference-generation-without-gates.md) first.** Both of
ADR 0006's validation gates are dropped for v1, so **nothing** stands between a clip you
generate and the band all coaching is measured against. Your eyes on the video are the only
quality check that exists. A band built this way is a smoke-test artifact and must not reach
anyone outside the team.

---

## Where files go

```
scripts/reference-inbox/<skill-id>/       ← drop new clips here
    flow-2026-08-02-a.mp4                    the video
    flow-2026-08-02-a.txt                    the prompt (same basename)

scripts/reference-archive/<skill-id>/     ← ingest moves them here afterwards
```

- **Basenames must match.** `foo.mp4` pairs with `foo.txt`. A clip with no `.txt` still
  ingests, but warns — see "Why the .txt matters" below.
- The only skill id that works today is **`basketball-free-throw`**.
- Both folders are gitignored (large media). Their durable home is Supabase: the mp4 in the
  `video-clips` bucket, the prompt in `video_clips.generation`.
- Never put clips in `scripts/downloads/`. That folder is read by *both*
  `seedReferenceClips.ts` and `analyzeAttempt.ts`, which is how a clip ended up being both a
  reference and an attempt graded against itself — [issue #39](https://github.com/zhangtravis/shazam-for-skills/issues/39).

### What a `.txt` looks like

```
cohort: adult-male
prompt: Static locked-off camera, side profile, no movement. One tall adult male
basketball player, alone, in an empty indoor gym. He settles at the free throw
line, dips his knees, rises and releases the ball. Holds the follow-through...
```

### Why the `.txt` matters

With both validation gates dropped, **prompt iteration is the only quality loop that exists.**
The file lands in `video_clips.generation` as jsonb so "which prompts produced the clips in
this band?" stays answerable. The `cohort:` line is for [#21](https://github.com/zhangtravis/shazam-for-skills/issues/21)
(reference bands per demographic), which isn't built — recording it now means the data is
already there when it lands, with nothing to regenerate.

---

## Workflow

⚠️ Flow is an active Labs product and its UI moves. These steps are shaped to survive that,
but button names may differ.

1. **`labs.google/flow`**, sign in. Check your **credit balance** (usually top-right) — the
   daily free allowance is the real constraint, not time.
2. **New project**, named per skill (e.g. `free-throw-references`).
3. Choose **Text to Video** — not Frames-to-Video or Ingredients, which need input images.
4. **Paste one prompt whole.** Don't summarize it; the camera and framing clauses are the
   load-bearing part.
5. Set the options below.
6. **Generate** (~1–3 min), then **watch it** against the checklist before downloading.
7. **Download the mp4.** Do **not** use "Extend" to lengthen a clip — it introduces a seam
   mid-motion that phase detection reads as a real reversal.
8. Save the mp4 and its `.txt` into the inbox folder above.

### Options

| Setting | Use | Why |
|---|---|---|
| Aspect ratio | **9:16 portrait — not negotiable** | See below. Landscape does not have the vertical room for a raised arm plus feet in frame |
| Duration | **8s** (max) | A free throw plus a held follow-through doesn't fit comfortably in less |
| Model | fastest available | Quality difference doesn't matter for pose estimation; credits do |
| Outputs per run | lowest | Each output burns credits. Iterate on the prompt rather than buying lottery tickets |

### Why portrait, specifically

Measured on the first two real clips (2026-08-02), same prompt, one landscape and one portrait:

| | 1280x720 landscape | 720x1280 portrait |
|---|---|---|
| Raised arm at release | **exits the top of the frame** | headroom to spare |
| `followThroughHold` | 0.29s | 1.18s |
| `kneeBend` @dip | 122° | 142° |

A shot is a **vertical** motion — the wrist travels from hip to fully overhead — and 16:9 cannot
hold that plus the feet. When the wrist leaves the frame MediaPipe does not report a failure; it
returns a confident position for a landmark it cannot see, which is the same class of bug that
made `peak_height` pick the wrong arm (`docs/PIPELINE.md` §4.2).

Portrait also matches how real attempts arrive — phones held upright — which keeps
`wristYImage` (normalized to frame height) on the same footing for references and attempts.

**If a generation comes back landscape, reject it.** Do not crop it to portrait afterwards
either: cropping changes the normalization without changing what was recorded, so the framing
stops matching what a phone would produce.

---

## Accept / reject checklist

Be strict. Rejecting is cheap; a bad clip in the band is not, because
`buildToleranceProfile` uses raw `[min, max]` (`pipeline/src/diff.ts:12`) — **one clip
defines an endpoint of the range.** A single clip with a 40° elbow against real form of
85–95° gives a band of `[40, 95]`, after which every user passes that check and the coaching
for that metric goes silent with nothing reporting it.

**Reject if any of these is true:**

- The clip is landscape rather than 9:16 portrait
- Feet or head leave the frame at any point, **or the raised arm exits the top edge**
- The camera pans, zooms, drifts, or cuts
- More than one person visible
- The clip ends at or before the ball leaves the hand
- Slow motion or a speed ramp
- Front-on or directly behind the athlete
- Limbs warp, blur into the body, or change length — AI video does this, and MediaPipe will
  return confident landmarks for it anyway

**Accept when:** side-on, whole body, static camera, complete motion, finish visibly held
for about a second.

Expect to reject **roughly half**. Budget ~15 generations for 6–8 usable clips.

### Screening without watching everything

`followThroughHold` is the only metric measured in **seconds**, so it can be read directly
against what the prompt asked for — it doubles as a prompt-compliance check. Extract a clip,
compute its metrics, and a `followThroughHold` far below the two seconds you requested means
the clip did not do what you asked. Only pull frames for the ones that look wrong.

On the first two clips this flagged the bad one before anyone looked at a frame: 0.29s against
a requested 2s, which turned out to be an arm leaving the top of the frame.

---


## What to vary — nothing, for now

The band is `[min, max]` across clips, so **its width is exactly the variance you introduce.**

**v1 deliberately introduces none.** One prompt per skill, run repeatedly. Every axis of
variation is deferred:

| Axis | v1 | Deferred to |
|---|---|---|
| Camera angle | fixed side profile | never — angle changes measured values without changing form, and all angles pool into one profile with no correction (`docs/ARCHITECTURE.md`) |
| Gender, age | one adult male | [#21](https://github.com/zhangtravis/shazam-for-skills/issues/21) cohort schema |
| Build, clothing, setting | whatever the single prompt yields | [#21](https://github.com/zhangtravis/shazam-for-skills/issues/21) / [#32](https://github.com/zhangtravis/shazam-for-skills/issues/32) |

The reason is `reference_bands` being `UNIQUE(skill)` — one band per skill, no cohort dimension.
A 6'8" man and a 5'2" woman have genuinely different correct elbow angles, so pooling them does
not average the two, it **widens the band to span both** and everyone in between passes
automatically. Until cohorts exist, the narrowest honest population is the only one that means
anything.

**Variation still arrives on its own.** Flow is non-deterministic: the same prompt run six times
gives six genuinely different clips — different bodies, gyms, and timing. That is the spread the
band gets, and it is spread around one intended technique rather than across several.

**Know the failure mode this trades into.** A narrow band is not free. `aggregateToleranceBand`
documents the limit case: at `nClips === 1` a band has `min === max === mean` and flags
essentially every attempt as wrong. Near-identical clips approach that, so if coaching starts
flagging everything, the band is too tight — not the user's form. That is the opposite of the
one-bad-clip-silences-a-metric failure, and it is the one v1 is choosing.

**Target per skill: 6 clips from one prompt.** Minimum 5; below that the ingest warns loudly.

---

# Prompts

Every prompt is five slots. Slots 1, 4, and 5 encode the pipeline's requirements and never
change between skills:

```
[1 CAMERA]   Static locked-off camera, side profile, no movement.
[2 SUBJECT]  One adult male <athlete>, alone, in <setting>.
[3 ACTION]   <the complete motion, named beat by beat>
[4 HOLD]     Holds the finish position for two seconds after <the release point>.
[5 LIMITS]   Full body in frame head to feet throughout. One continuous shot,
             no cuts, normal speed, even lighting, plain background.
```

## Basketball free throw — usable today

**One prompt, run ~12 times for 6 keepers.** Do not edit it between runs; changing the wording
mid-set reintroduces the variation this version is trying to avoid.

```
Static locked-off camera, side profile, no movement. One adult male basketball
player, alone, in an empty indoor gym. He settles at the free throw line, dips his
knees, rises and releases the ball. Holds the follow-through with his arm extended
and wrist snapped down for two seconds after the ball leaves his hand. Full body in
frame head to feet throughout. One continuous shot, no cuts, normal speed, even
lighting.
```

## Other skills — blocked on the skill registry (#11)

**The goal is 3–5 skills ([#22](https://github.com/zhangtravis/shazam-for-skills/issues/22)),
non-basketball first. Nothing below can be ingested yet.**

`Phase` is hardcoded to `setup | dip | release | followThrough` and `ContractMetrics` to
basketball's six metrics (`pipeline/src/types.ts:43`). A soccer clip run through
`analyzeReferenceClip` **will not error** — it will confidently compute a "dip" and a "release"
from a kicking motion and write a garbage band. Generalization is
[#11](https://github.com/zhangtravis/shazam-for-skills/issues/11) (skill registry: declarative
skills + a phase-strategy library), and it is the blocker for this whole section.

Generate anyway if you have spare daily credits — prompt iteration is the slow part and clips
keep. **One prompt per skill, run repeatedly**, same rule as basketball. Each skill's
`laterality` block is noted, since that is the one per-skill declaration the current code
already supports.

### Soccer instep drive
`limbSet: 'legs'` · `landmark: 'ankle'` · `signal: 'excursion'`

```
Static locked-off camera, side profile, no movement. One adult male soccer player,
alone, on an empty grass pitch. He takes two approach steps and strikes a stationary
ball with his instep. Holds the follow-through with his kicking leg extended for two
seconds after contact. Full body in frame head to feet throughout. One continuous
shot, no cuts, normal speed, daylight.
```

### Golf drive
`limbSet: 'arms'` · `landmark: 'wrist'` · `signal: 'excursion'`

```
Static locked-off camera, facing the golfer down the target line, no movement. One
adult male golfer, alone, on an empty driving range. Full swing: address, takeaway,
backswing, downswing, impact, and a held finish position for two seconds. Full body in
frame head to feet throughout. One continuous shot, no cuts, normal speed, morning
light.
```

### Tennis serve
`limbSet: 'arms'` · `landmark: 'wrist'` · `signal: 'excursion'`

```
Static locked-off camera, side profile behind the baseline, no movement. One adult
male tennis player, alone, on an empty court. Complete serve: ball toss, trophy
position, racket drop, contact overhead, and follow-through across the body held for
two seconds. Full body in frame head to feet throughout. One continuous shot, no cuts,
normal speed, even lighting.
```

### Baseball swing
`limbSet: 'arms'` · `landmark: 'wrist'` · `signal: 'excursion'`

```
Static locked-off camera, side profile, no movement. One adult male baseball player,
alone, hitting off a tee on an empty field. Complete swing: stance, load, stride,
rotation, contact, and a held finish for two seconds. Full body in frame head to feet
throughout. One continuous shot, no cuts, normal speed.
```

### Barbell back squat
Would need `model: 'bilateral_symmetric'`, which **throws today** — declared in
`pipeline/src/laterality.ts` with no implementation and no consumer.

```
Static locked-off camera, side profile, no movement. One adult male weightlifter,
alone, in an empty gym. One complete back squat: standing start, controlled descent
below parallel, drive up, and a two-second pause standing at the top. Full body in
frame head to feet throughout. One continuous shot, no cuts, normal speed, even
lighting.
```

---

## After generating

Tell Claude, and the ingest runs. Even 2–3 clips proves the path end to end — the driver
warns loudly below the 5-clip floor, which is correct behaviour, not a failure.

**Before the first ingest**, migration `0007_reference_source.sql` must be applied (it adds
`video_clips.source` and `.generation`). Apply it the same way `0001`–`0006` were, via the
Supabase CLI.

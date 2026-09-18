---
name: adding-a-movement
description: Use when adding a new coachable movement to this repo (tennis groundstroke, barbell squat, golf iron swing, or any non-sport motion) - authoring content/skills/<id>.json, extending the phase/measurement/metric vocabulary the movement needs, ingesting its reference clips, or debugging phase detection that works on basketball but misfires on another movement.
---

# Adding a movement

## Overview

**Naming, first.** This repo calls the thing being coached a *skill*
(`content/skills/*.json`, `skill-registry`, `SkillDefinition`) - the same word Claude Code uses
for the file you are reading. To keep them apart, this document says **movement** for the
product-domain thing: a golf iron swing, a barbell squat, a violin bow stroke. Nothing about
the motion has to be athletic; the pipeline only requires a body, one repetition, and a camera.
The files on disk still say `skill`, and that is the name to use in code.

A new movement is **a JSON declaration plus additions to the shared vocabulary**. It is never a
branch on skill id inside `pipeline/` - that is the stated failure condition of the whole
registry bet (`docs/decisions/0016-skill-registry-verdict.md`). If you find yourself writing
`if (skill.id === ...)` anywhere in `pipeline/`, stop and redesign the declaration.

Golf is the worked example. It cost ten tasks, but only one of them authored JSON. The other
nine were empirical measurement and vocabulary additions, which is where this workflow puts
its weight.

**Read before starting:** `docs/decisions/0016-skill-registry-verdict.md` (what the registry
can and cannot express), `references/vocabulary.md` (what is declarable today),
`references/traps.md` (what has already gone wrong, with evidence).

## The order (do not reorder)

| Phase | Output | Gate before moving on |
|---|---|---|
| 0. Expressibility | go / no-go against ADR 0016's four limits | The movement fits, in writing |
| 1. Clips | 2 committed pose fixtures + 5-6 curated reference clips | The human picked every range, and you verified tracking on each by overlay |
| 2. Ground truth | hand-read phase frames, smoothing sweep, metric spread | Numbers written down |
| 3. Vocabulary | new measurements/strategies/metric fields, TDD | `npm test --workspace pipeline` green, basketball byte-identical |
| 4. Author | `content/skills/<id>.json` | `loadSkill('<id>')` returns without throwing |
| 5. Real-clip test | `pipeline/test/<id>Skill.test.ts` | Phases within tolerance of hand-read ground truth |
| 6. Ingest | `reference_bands` row from >= 5 clips | Ingest prints 5/5 and a band |
| 7. End to end | a real attempt with real coaching | `devtools/review` live-run prints `ok=true` |
| 8. Handoff | STATE.md, SESSION-NOTES.md, commit | Both repo gates pass |

---

## Phase 0 - Is the movement expressible?

Answer all four in writing before touching a file. Each is a hard limit today, not a
preference (ADR 0016 § Scope of the claim):

1. **Speed IS now expressible, with a caveat.** `MeasurementFn` can see the previous
   DETECTED frame's world landmarks and the true elapsed time since it (`prevWorld`/
   `dtSeconds` - added for tennis backhand's `wristSpeed`, issue #22). A differenced
   velocity signal is much noisier than a position signal, though: `global_extremum_after`
   now smooths before searching for exactly this reason (measured on real backhand clips -
   a single-frame landmark-jitter spike in raw wristSpeed exceeded the genuine swing peak).
   Expect to need a wider smoothing window and more real-clip verification than a
   position-based signal - do not assume a velocity signal will just work.
2. **Body landmarks only?** MediaPipe Pose returns 33 body landmarks. No racket, club, bat,
   ball. `estimator: "body"` is the only implemented value.
3. **One repetition per clip?** `Phases` is `Record<string, number>` - one frame per phase.
   Gait, swimming, rowing have no representation.
4. **Limbs symmetric, or exactly one dominant?** There is no way to say two limbs do
   *different* jobs. A tennis serve's tossing arm vs racket arm hits this wall.

Any "no" means the shared library needs real design work first. Open an issue; do not
work around it in the skill file.

**Two more the library does not check, and neither does ADR 0016.** They decide whether usable
footage exists at all, so answer them before harvesting anything:

5. **Does the athlete stay in one place?** Golf and a free throw do. A volleyball approach, a
   run-up, a skating stride do not. An athlete who crosses the frame breaks image-x
   displacement metrics (they measure where he ran) and makes `torsoLengthImage` drift with
   distance from camera, so it cannot normalize anything. Measured on real volleyball footage:
   hip centre travels 0.35-0.75 of frame width. Golf's stays inside a few percent.
6. **Is the athlete alone in frame - in reference footage AND in a real user's attempt?**
   MediaPipe Pose returns exactly ONE person and does not track identity across frames. A team
   sport has other players in shot by nature, and coaching footage usually has a coach in it.
   You can curate around this for reference clips; you cannot curate a user's own video.

## Phase 1 - Clips: you harvest, the human chooses, you verify

Two clip sets, for two purposes. Do not mix them up.

- **Pose fixtures** (committed, 2) - drive `pipeline/test/<id>Skill.test.ts`. One ordinary clip
  and one **adversarial** one: golf's slow-motion fixture is the only clip that inverts `top`
  and `finish`, and it is what exposed the global-extremum anchor as coincidence. A synthetic
  fixture cannot do that - `CLAUDE.md`'s real-clip rule.
- **Reference clips** (gitignored, 5-6) - become the tolerance band every user is graded
  against. `docs/GENERATING-REFERENCE-CLIPS.md` is the accept/reject standard and the reason
  the band is `[min, max]`, so one bad clip silences a metric.

**Step 5 belongs to the human and cannot be delegated.** Only a person can say which range is
the repetition they want coached. Your job is to make that choice cheap: hand them screened
sources, real frame numbers, and a command to run.

### 1. Harvest

```bash
npm run harvest-youtube --workspace scripts -- "<movement> slow motion side view" --limit 6 --out <movement>-source
```

Run **two differently-worded queries**; the second returns mostly the same videos, which is
itself the signal that the niche is exhausted. Prefer **slow motion** - more frames through the
fast part of the motion is strictly better for phase detection, and slow-motion clips are
common for exactly the movements people want coached. Everything lands in
`scripts/harvest-inbox/<label>/`, raw and UNREVIEWED.

### 2. Screen by contact sheet

You cannot watch a video, so make one image per clip and look at it:

```bash
ffprobe -v error -select_streams v:0 -show_entries stream=width,height,r_frame_rate \
  -show_entries format=duration -of default=nw=1:nk=1 <clip>.mp4
ffmpeg -v error -i <clip>.mp4 -vf "fps=16/<durationSeconds>,scale=240:-1,tile=4x4" -frames:v 1 sheet.png -y
```

Read `sheet.png`. Reject outright: compilations and highlight reels (a cut every few seconds),
broadcast footage (pans, zooms, replays), anything where the subject is small in frame, and
anything where the athlete leaves frame. Keep: one athlete, static camera, side-on, whole body.
Expect to reject over half. **Record the frame rate per clip** - it differs (29.97 / 30 / 59.94
in one harvest) and every frame-to-timestamp conversion below needs the real one.

### 3. Extract and probe the survivors

```bash
npm run extract-clip --workspace scripts -- <clip>.mp4 --out <clip>.json
npm run probe-movement --workspace scripts -- <clip>.json --trace wristCenterHeightImage --step 5
```

`extract-clip` runs the **production** extractor - the MediaPipe iOS SDK, via
`mac-reference-harness/` in the Simulator (ADR 0015). It needs Xcode, `xcodegen` and
CocoaPods, and costs an Xcode build plus a Simulator cycle, so pass several clips in one call
where you can. **Do not use `extractor/extract_poses.py`.** It still runs, but it is not the
software the product ships, so a fixture or a screening verdict produced with it is evidence
about a different extractor.

`probeMovement.ts` reports detection rate, body continuity, how far the athlete travels, every
measurement's extrema and the frame each lands on, and an ASCII trace for locating repetitions.
Below 100% detection, or a travel figure over ~0.15, is a finding to report, not to absorb.

**Footage with more than one body in it is handled for you.** `extract-clip` asks for two poses
per frame by default and keeps the one that moves, reporting what it did:

```
[extract] 142 frame(s) held more than one person; kept the one that moves (56/301 frames, path 0.579, vertical 0.187)
```

Raise it with `--num-poses 3` (or more) for a busy gym. The same selection runs on the phone for
a real attempt (`app/lib/onDeviceExtraction.ts`, three poses), so reference clips and attempts
pick their subject the same way.

Why it matters: MediaPipe returns ONE pose by default with no indication that anyone else was in
frame, which is how two volleyball clips came to be extractions of a bystander - 100% detection,
no discontinuity, the athlete's jump simply absent. Selection ranks by **per-frame speed**, not
total distance, which rewards whoever is on screen longest (measured: a shuffling blocker beat
the hitter 1.023 to 0.680 on total path, and lost 0.0034 to 0.0077 on speed).

To inspect the choice rather than accept it, run the selector directly - it prints every track,
warns when the margin is not decisive, `--track N` exports a runner-up to look at, and
`--by vertical` ranks by height change instead, which favours a jump over a walk:

```bash
npm run select-moving-subject --workspace scripts -- <clip>.json --out <chosen>.json
```

**When the subject is too small in frame, no setting rescues him** - MediaPipe simply does not
detect him, and `--num-poses 4` yields zero frames with a second pose. Crop in on him first
(`cutSegment.ts --crop`), which makes him large enough to detect, then extract again.

### 4. Verify the right person was tracked - by looking

```bash
npm run overlay-frames --workspace scripts -- <clip>.mp4 <clip>.json 760 850 940
```

Draws the extracted skeleton back onto those real frames. **Read the images.** This step is not
optional and no numeric check replaces it: a slow identity switch between two bodies moves
~0.036 of frame width per frame, under any per-frame threshold loose enough to survive a real
jump. `continuityReport` says so itself, and `scripts/test/clipScreening.test.ts` pins the
limitation with a test named for it.

Pick frames spanning the repetition - before, at, and after the moment of interest.

### 5. Hand the ranges to the human

Give them a table and stop. Per source: path, **frame rate**, the range you believe holds one
repetition **in seconds**, what you verified about it, and what is wrong with it. Then the
command, filled in:

```bash
npm run cut-segment --workspace scripts -- <video> --start 43.0 --end 48.5 \
  --skill <movement-id> --out <name>              # [--crop W:H:X:Y to remove a second body]
```

It writes `scripts/reference-inbox/<movement-id>/<name>.mp4` plus a `.txt` sidecar carrying the
source URL and range, and always re-encodes - `-c copy` snaps to the nearest keyframe and
silently shifts the range. A crop can be judged first with `--at <seconds> --preview`. **Crop
every clip of a movement the same way**, or the band pools clips whose normalization differs.

Tell them what makes a range bad: a cut, dissolve or zoom inside it; a hand or foot leaving
frame; a second person crossing the athlete; more or fewer than exactly one repetition; a start
that is already mid-motion.

### 6. Verify what came back, then build the fixtures

Re-run steps 3 and 4 on each cut clip - a range can be right about the motion and still contain
a transition. Then extract the two you want as fixtures into
`pipeline/test/fixtures/real-clip-<movement>-<view>-<name>.json` and commit those.

**Every `npm run ... --workspace scripts` command executes from `scripts/`**, so paths you pass
are resolved relative to that directory, not the repo root. Pass absolute paths, or `cd scripts`
first - the same trap that already bites `ingest-references-ios`.

| Tool | Answers |
|---|---|
| `npm run probe-movement --workspace scripts --` | Is this clip usable, and what do its signals do? |
| `npm run overlay-frames --workspace scripts --` | Is the pipeline tracking the person I think it is? |
| `npm run extract-clip --workspace scripts --` | Landmarks for a clip, through the production iOS extractor, with the athlete already selected. |
| `npm run select-moving-subject --workspace scripts --` | Inspect or override that selection - every track, its score, and `--track N` to export a runner-up. |
| `npm run cut-segment --workspace scripts --` | Cut one repetition, with provenance, without a keyframe shift. |

## Phase 2 - Ground truth, before you author anything

This is the phase people skip, and it is the phase that decides whether the skill works.
Golf's plan carries a whole "Empirical grounding (measured, do not re-derive)" section for
exactly this reason.

Produce three artifacts:

1. **Hand-read phase frames** for every fixture and reference clip. Read them off the smoothed
   signal trace (`devtools/review`'s feature chart shows it) or frame-by-frame. Write the
   frame index and the date you read it into the test file's comments.
2. **A smoothing-window sweep.** `9` is basketball's number, sized for a ~1.7s free throw at
   24fps. On golf it mislocates phases on 3 of 4 clips. Sweep `9, 13, 17, 21, 25, 31, 41` and
   pick a value in the **middle of the plateau** of correct results, not one step from the
   cliff.
3. **Measured metric spread** across your clips, per candidate metric. Tolerances in the skill
   file must be chosen against this, and the real-clip test's sanity bounds must be
   deliberately **wider** than it - the test catches a broken measurement, it does not police
   style.

**Also check whether a global extremum is a stable anchor.** Compute the candidate anchor
signal on every clip and compare the competing extrema's magnitudes. If two of them separate
by less than clip-to-clip noise (golf: 0.014 normalized units, and they invert outright on one
clip), any magnitude-comparing anchor is a coin flip. Anchor on shape and position instead
(`initial_plateau`) and walk forward.

## Phase 3 - Extend the vocabulary (only what is missing)

Enumerate what already exists before adding anything - see `references/vocabulary.md` for the
commands. Add a primitive only when no combination of existing ones expresses the motion.

Rules for every addition, all carried from golf:

- **TDD.** Failing test first (`superpowers:test-driven-development`), and prefer a real-clip
  assertion to a synthetic one.
- **New params default to existing behaviour.** A declarable smoothing `window` defaults to 9;
  basketball's declaration is unchanged, and its output stays byte-identical against
  `pipeline/test/fixtures/golden-basketball.json`.
- **Declared-but-unimplemented throws, pointedly.** Never degrade silently. Match the existing
  refusals in `strategies.ts` (`comparatorFor`, `initial_plateau`'s tolerance range) and
  `laterality.ts`.
- **`pipeline/` stays pure** - no `fs`, no `path`, no network. A test may read disk; the
  package may not.
- **Never edit** `pipeline/test/keyEvents.test.ts` or `keyEventsSmoothingBoundary.test.ts`.
- **Suspect every constant you touch.** Two of golf's five additions exist because a
  correct-looking constant encoded a basketball assumption invisibly while one skill was in
  the registry.

If a new primitive is a real design decision (a new laterality model, a new estimator), write
an ADR in `docs/decisions/`.

## Phase 4 - Author `content/skills/<id>.json`

Start from `templates/skill-template.json`. Field semantics and every rule
`skill-registry/validateSkill` enforces are in `references/vocabulary.md`.

The three that bite hardest:

- `phases[]` is **resolution** order (a later phase may reference an earlier one via `from`).
  `phaseOrder[]` is **display** order. They must name the same set, and every `metric.phase`
  must appear in both.
- `visibility` is **required** on a metric unless its unit is `s` or it declares
  `baselinePhase` - and is **rejected** when it declares `baselinePhase`. Point it at a real
  0..1 tracking-quality signal (a `minVisibility` measurement), never at a geometric one.
- `referenceView` is a camera classification from `pipeline/src/cameraAngle.ts`, not plain
  English. A golf down-the-line clip is **sagittal**.
- `whyItMatters` is **required on every metric** - `validateSkill` rejects a skill file that
  omits it. It is the mechanism the coach call is grounded in, not model recall: `coach`'s
  system prompt is only allowed to combine and rephrase the `whyItMatters` lines of a phase's
  flagged metrics, never assert a mechanism absent from them. Write it as **true of the
  measurement itself, not of a particular athlete** - a claim about what the number means, not
  an instruction ("too open and the shot becomes a push from the chest," not "keep your elbow
  in"). Full design and the grounding rule: `docs/superpowers/specs/2026-09-10-per-phase-coaching-design.md`
  § 3.

**The drill catalog is not decoration - author it in this phase.** `drillCatalog[]` is what
the coach call is *allowed* to recommend: its `name`s become the `enum` for the tool schema's
`drillNames`, so Claude cannot invent a drill, and each entry's `fixes` (metric names) is what
`coach/src/fallback.ts` matches on when the Claude call fails. Full shape, the three jobs it
does, and the authoring rules are in `references/vocabulary.md` § The drill catalog.

`drillCatalog: []` is legitimate and loads fine - an empty catalog still gets real Claude
coaching (the `enum: []` 400 is fixed in `coach/src/schema.ts`), and drills can be added later
as a pure JSON edit, no code change. But ship `[]` deliberately, not by omission, because
three things follow from it: no drills render, the fallback path has no practice plan to offer
at all, and in the app **"this movement has no drills authored" is indistinguishable from
"your form had no flaw worth drilling"** - both render nothing. Golf sat at `[]` from authoring
until 2026-09-10 and the gap only surfaced when a real attempt produced real Claude coaching
with an empty drill list and nobody could tell which of the two it meant.

Two authoring rules worth restating here, because both fail silently:

- **Every `fixes` entry must name a declared `metrics[].name`.** `validateSkill` checks that
  `fixes` holds strings, not that the strings mean anything, so a typo loads clean and that
  drill is then never matched by the fallback. `skill-registry/test/load.test.ts` pins this
  across every skill on disk.
- **Leave no metric uncovered.** A metric that no drill `fixes` has no fallback remedy.

Verify it loads:

```bash
npx tsx -e "import {loadSkill} from 'skill-registry'; console.log(loadSkill('<id>').name)"
```

## Phase 5 - Prove it on real clips

Create `pipeline/test/<id>Skill.test.ts`. Model it on `pipeline/test/golfSkill.test.ts`, which
asserts four things - copy all four shapes:

1. Every phase within a stated frame tolerance of hand-read ground truth (golf: +/-12 frames,
   "allowed to disagree with a human eye by ~0.4s, not to land on a different event").
2. Phases strictly increasing.
3. Metrics inside physically sane bounds, wider than the measured spread.
4. Laterality resolves as declared, never guessing.

The skill file is read from disk by the test rather than copied inline - a hand-written copy
drifts from `content/skills/` with nothing noticing.

Gate: `npm test --workspace pipeline`.

## Phase 6 - Ingest reference clips and build the band

```bash
cd scripts && npx tsx ingestReferencesIOS.ts <skill-id>
```

**From `scripts/`, not the repo root** - `npm run ingest-references-ios` does not resolve from
root. Needs Xcode + `xcodegen` + CocoaPods, and `xcodebuild -downloadPlatform iOS` if the
Simulator runtime is missing. Minimum 5 clips or it warns loudly; a band from fewer is
meaningless (`nClips === 1` gives `min === max === mean` and flags everything).

Read `references/traps.md` § Ingest before the first run - a clip that uploads but fails
extraction is skipped forever and needs a specific recovery.

## Phase 7 - Prove it end to end

```bash
npm start --workspace devtools-review
# POST /api/live-run?skill=<skill-id> with a curated clip from scripts/reference-archive/<skill-id>/
```

Expect every stage: extraction `N/N`, all phases resolved to real frame numbers, metrics,
diff, `Claude: n drill(s)`, `4/4 key-frame stills`, `ok=true`.

**Restart the server after any code change** - it does not watch files, and a stale server
verifies the wrong build.

Then re-run basketball on `flow-2026-08-02-right.mp4` as a regression. It must be unchanged.

**Be honest about what this proves.** The live-run uses the deprecated Python extractor and
calls the pipeline in-process. It does not exercise `app/`'s on-device capture or the
`api` -> `evaluate_jobs` -> `coachWorker` queue. Say so in STATE.md rather than claiming the
movement is live.

## Phase 8 - Handoff

Both gates, then the docs (`CLAUDE.md` § Session end):

```bash
npm test --workspace pipeline
npm run check-state --workspace scripts
```

- Rewrite `STATE.md` to match reality. Nothing enters "Works today" without the command and
  its observed output.
- Prepend one `SESSION-NOTES.md` entry. "What this means for you" is the only part that cannot
  be reconstructed from `git log` - name every new vocabulary primitive, because the next
  movement can use it.
- `Closes #N` in the commit message. Work lands on `main` directly (ADR 0008).

## Red flags - stop

| Thought | Reality |
|---|---|
| "I'll pick tolerances that look reasonable" | Tolerances come from measured spread. Go back to Phase 2. |
| "The default smoothing window is probably fine" | It is basketball's number. Sweep it. |
| "A synthetic fixture proves the phases" | It cannot reproduce the case that breaks you. Real clips. |
| "Just one `if (skill.id === ...)` in pipeline/" | That is the registry bet's stated failure condition. |
| "The harvested clip looks fine" | `pga-11s-24s.mp4` looked fine and collapses address onto frame 1. |
| "Continuity is clean, so tracking is fine" | A slow identity switch moves ~0.036/frame and evades it. Overlay the frames and look. |
| "I'll pick the clip ranges myself" | Which repetition gets coached is the human's call. Hand them frame numbers and a command. |
| "Detection is 96%, close enough" | The missing 4% is usually the transition that ends the usable range. Find out where it is. |
| "Phases resolve, so it works" | Golf resolved phases for days while producing zero coaching. Phase 7. |
| "I'll write STATE.md as code-complete" | That is two statuses. Run the command or do not claim it. |
| "Drills can come later" | They can, but `[]` renders identically to "no flaws worth drilling" and leaves the fallback with no plan. Ship it deliberately. |

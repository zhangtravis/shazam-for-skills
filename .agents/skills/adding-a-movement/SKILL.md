---
name: adding-a-movement
description: Use when adding a new coachable movement to this repo (tennis groundstroke, barbell squat, golf iron swing, or any non-sport motion) - authoring content/skills/<id>.json, extending the phase/measurement/metric vocabulary the movement needs, ingesting its reference clips, or debugging phase detection that works on basketball but misfires on another movement.
---

# Adding a movement

## Overview

**Naming, first.** This repo calls the thing being coached a *skill*
(`content/skills/*.json`, `skill-registry`, `SkillDefinition`) - the same word Codex uses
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
| 1. Clips | 2 committed pose fixtures + 5-6 curated reference clips | You watched every clip |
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

## Phase 1 - Clips

Two different clip sets, for two different purposes. Do not mix them up.

- **Pose fixtures** (committed, 2 clips) - drive `pipeline/test/<id>Skill.test.ts`. Pick one
  ordinary clip and one **adversarial** clip: golf's slow-motion fixture is the only one that
  inverts `top` and `finish`, and it is what exposed the global-extremum anchor as coincidence.
  A synthetic fixture cannot do this - `AGENTS.md`'s real-clip rule.
- **Reference clips** (gitignored, 5-6) - become the tolerance band every user is graded
  against. `docs/GENERATING-REFERENCE-CLIPS.md` is the human half: Flow prompts, the
  accept/reject checklist, why the band is `[min, max]` so one bad clip silences a metric.

Harvest real footage with `npm run harvest-youtube --workspace scripts -- "<query>" --out <label>`.
It lands in `scripts/harvest-inbox/<label>/`, **raw and UNREVIEWED**. Watch each clip. Only
hand-copy keepers into `scripts/reference-inbox/<skill-id>/`, each `.mp4` paired with a
same-basename `.txt` (`cohort:` + `prompt:` lines).

Make the committed fixtures with the deprecated-but-working Python extractor:

```bash
extractor/.venv/bin/python extractor/extract_poses.py \
  scripts/harvest-inbox/<label>/<clip>.mp4 \
  --out pipeline/test/fixtures/real-clip-<movement>-<view>-<name>.json
```

Expect `N/N frames detected (WxH @ FPSfps)` on stderr. Anything short of 100% detection means
pick a different clip.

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

`drillCatalog: []` is legitimate - an empty catalog now gets real Codex coaching (the
`enum: []` 400 is fixed in `coach/src/schema.ts`). Drills can be added later as a JSON edit.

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
diff, `Codex: n drill(s)`, `4/4 key-frame stills`, `ok=true`.

**Restart the server after any code change** - it does not watch files, and a stale server
verifies the wrong build.

Then re-run basketball on `flow-2026-08-02-right.mp4` as a regression. It must be unchanged.

**Be honest about what this proves.** The live-run uses the deprecated Python extractor and
calls the pipeline in-process. It does not exercise `app/`'s on-device capture or the
`api` -> `evaluate_jobs` -> `coachWorker` queue. Say so in STATE.md rather than claiming the
movement is live.

## Phase 8 - Handoff

Both gates, then the docs (`AGENTS.md` § Session end):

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
| "Phases resolve, so it works" | Golf resolved phases for days while producing zero coaching. Phase 7. |
| "I'll write STATE.md as code-complete" | That is two statuses. Run the command or do not claim it. |

# 0003. Laterality is a declared per-skill model, not a shooting-side function

**Date:** 2026-07-29
**Status:** Accepted — Richard signed off on the `pickShootingSide` and band-pooling change
**Deciders:** Travis, Richard

## Context

`pickShootingSide` selects the working arm by average wrist **visibility** across the clip:

```ts
side: rightVisibility >= leftVisibility ? 'right' : 'left'
```

`docs/PIPELINE.md` §4 is explicit that this is reliable for side-view clips and "essentially a
coin flip" for back-view clips, where both wrists are similarly visible.

Four of the six contract metrics are arm metrics (`elbowAngle`, `elbowFlare`,
`releaseElbowExtension`, `followThroughHold`). A wrong pick measures the **guide arm**, which
does not extend and does not follow through. That is not noisy data, it is a different motion.
The previous build hit this on a real back-view clip: the wrong side moved the detected `setup`
frame from 49 to 59, about a third of a second of mistimed coaching.

Two things make this more urgent now than before:

1. **Band pooling removed the containment.** The previous build grouped reference clips by
   camera angle, so a mis-sided back-view clip only corrupted the `back` band. This repo pools
   every clip for a skill into one band (`buildToleranceProfile`), so one mis-sided clip
   corrupts the only band that exists. Pooling did not create the bug; it removed the blast
   radius that was hiding it.
2. **"Shooting side" does not generalize.** We intend to ship multiple sports. Soccer's working
   limb is a **leg**. Golf is bilateral, and what matters is stance handedness. A squat has no
   dominant limb at all, and there the left/right **asymmetry is itself the metric worth
   coaching**. A function named `pickShootingSide` returning `'left' | 'right'` cannot express
   any of that.

## Decision

Replace visibility-based side detection with a **kinematic** signal, and make laterality a
declared property of each skill rather than a hardcoded function.

```yaml
# skills/basketball-free-throw.yaml
laterality:
  model: dominant_limb     # dominant_limb | bilateral_symmetric | stance_handedness
  limb_set: arms           # arms | legs
  signal: peak_height      # peak_height | excursion | angular_velocity
  landmark: wrist
```

- **`dominant_limb`** — the limb with the greatest declared signal over the motion window.
  Motion-based, not visibility-based, so it works from any camera angle. Basketball reads wrist
  peak height. Soccer reads ankle excursion. Same code, different config.
- **`bilateral_symmetric`** — do not pick a limb. Compute both sides and expose the delta as a
  first-class metric.
- **`stance_handedness`** — derive from body orientation relative to motion direction.
  *Implemented 2026-09-14 for golf* as the direction the hands orbit the body through the swing
  (`swingRotation`, `pipeline/src/swing.ts`) - see `docs/PIPELINE.md` §4.2.

`pose_extractions.side_corrected` (currently a boolean, always `false`) generalizes to a nullable
`laterality_override`.

## Consequences

**Good**

- Pooled bands become correct rather than merely convenient.
- Works from any camera angle without needing to know the camera angle.
- Generalizes to legs, to bilateral skills, and to asymmetry-as-a-metric.
- Testable today against the existing `real-clip-free-throw-back` fixture, which is the exact
  case the current heuristic gets wrong.

**Bad**

- Changes a function every downstream stage depends on. Needs real-clip regression coverage
  before and after, not just synthetic tests.
- `dominant_limb` has its own failure mode: a clip where the working limb is occluded for the
  whole motion window. Fails differently from the visibility heuristic, not strictly less often.
- Adds a config surface that has to be authored correctly per skill.

## Alternatives considered

**Fix `pickShootingSide` in place and keep it narrow.** Smaller change, no config surface, and
it solves the immediate band-corruption risk. Rejected as the primary approach only because
every additional sport would re-open it, and soccer would need a differently-named function
doing the same thing on ankles. Still a reasonable fallback if the config surface proves to be
overhead without payoff.

**Restore per-camera-angle band grouping.** Would restore containment without touching side
detection. Rejected: it reverts a deliberate simplification, and it treats the symptom while
leaving reference clips silently mis-measured.

## Sequencing

Land this **before** canonicalization ([0005](0005-canonicalization.md)). It is smaller, it is
independently testable, and it removes the band-corruption risk immediately rather than waiting
on a larger pipeline stage.

## Update (2026-08-01, GitHub issue #9)

The `model`/`limbSet`/`landmark` config surface decided above is unchanged. The illustrative
`signal: peak_height` in the yaml sketch above is now stale: `content/skills.json`'s production
config uses `signal: excursion` instead, and `resolveLaterality` now also returns a `confident`
flag callers must check. `peak_height` turned out to have a second, distinct failure mode beyond
the occlusion-noise one this ADR anticipated in "Bad" - it measures final position, not range of
motion, so on a two-handed motion (free throw) a guide arm can legitimately end up higher than
the shooting arm and get picked with no bug involved. `excursion` (range of motion across the
clip) doesn't have that failure mode and was measured correct where `peak_height` wasn't (8/8 vs
4/8 on real clips checked). Even `excursion` has a real limit on a near-symmetric two-handed
release (margins as thin as 0.5% on `real-clip-free-throw-back`), which is why `confident` /
`marginRatio` and an explicit abstention path (`ambiguous_laterality` in `validity.ts`, and
excluding unconfident clips from `extractReferencePoses.ts`'s pooled band) exist now. Full
writeup: `docs/PIPELINE.md` §4.2.

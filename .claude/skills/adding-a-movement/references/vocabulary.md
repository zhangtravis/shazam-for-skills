# The declarable vocabulary

Everything a skill file may say. The source files are authoritative - the lists below are a
snapshot (2026-09-01) to orient you, and every one has a command that regenerates it.

## Enumerate what exists today

```bash
# Block-scoped so interface fields elsewhere in the file never leak in.
sed -n '/^export const MEASUREMENTS/,/^};/p' pipeline/src/measurements.ts | grep -E "^  [a-zA-Z]+:"
sed -n '/^export const STRATEGIES/,/^};/p'   pipeline/src/strategies.ts   | grep -E "^  [a-z_]+:"
sed -n '1,120p' pipeline/src/skill.ts                    # every declarable field, with doc comments
sed -n '1,60p' pipeline/src/laterality.ts                # LateralityModel union
cat content/skills/basketball-free-throw.json content/skills/golf-iron-swing.json
```

Read the doc comments in `pipeline/src/skill.ts`. They carry constraints this file does not
repeat.

## Top-level fields

| Field | Notes |
|---|---|
| `id` | Must equal the filename stem. Used as-is in API paths, storage paths, DB rows. |
| `name` | Human display name. |
| `estimator` | `"body"` only. `"body+object"` is anticipated, nothing implements it. |
| `referenceView` | `"coronal"` or `"sagittal"` - classifications from `pipeline/src/cameraAngle.ts`, not English. Down-the-line golf is **sagittal**: the athlete is side-on and the shoulder line runs away from the camera in depth. |
| `laterality` | See below. |
| `frameSignals[]` | `{ name, fn, params? }`. `fn` is a key into `MEASUREMENTS`. |
| `phases[]` | `{ name, strategy, params? }` in **resolution** order. |
| `phaseOrder[]` | **Display** order, read by `coach` and `app`. Same set as `phases[]`. |
| `metrics[]` | See below. |
| `alignmentSignal[]` | Frame-signal names used for DTW alignment. |
| `instructions[]` | Filming instructions shown to the user. State any restriction the metrics assume (golf: right-handed only). |
| `drillCatalog[]` | `{ name, why, how, fixes: string[] }`. **`[]` is legitimate** - empty catalogs get real Claude coaching. |
| `validity.armRaiseSignal?` | Opt-in gate. Names the frame signal carrying wrist height for `checkReleaseIsRaise`. A skill that omits it does not get the gate, which is correct - "we didn't see your shooting arm rise into a release" is basketball semantics. |

## Phase strategies

| Strategy | Params | Use when |
|---|---|---|
| `global_extremum` | `extremum: "min"\|"max"` | One unambiguous global peak/trough over the clip. Basketball's release. **Check first that the competing extrema separate by more than clip-to-clip noise.** |
| `nearest_local_extremum_back` | `from`, `extremum`, `window?` | Walk backward from a located anchor to the first reversal. |
| `nearest_local_extremum_forward` | `from`, `extremum`, `window?` | Walk forward. Golf chains three of these off `address`. |
| `initial_plateau` | `tolerance?` (fraction of the smoothed signal's range, 0<t<1, default 0.06), `window?` | The clip opens with the athlete still. Found by shape and position, never magnitude. Takes no `from`. |
| `fixed_offset_after` | `from`, `seconds` | A fixed time after an anchor. The only time-based strategy, so the only one sensitive to playback rate. |

`window` is the smoothing window, **default 9**. That default is basketball's number (a ~1.7s
free throw at 24fps). Golf declares 25. Sweep it - see SKILL.md Phase 2.

Both walks smooth first and stop at the **first reversal** rather than tracking a running
best. `docs/PIPELINE.md` §6.1-6.2 documents the two plausible-looking alternatives that are
both wrong. Do not rewrite that.

## Measurements

Angle/ratio: `elbowAngle`, `kneeAngle`, `elbowFlare`, `stanceWidthRatio`, `spineTiltFromVertical`.
Position: `wristYImage` (image y, **down-positive**), `wristCenterHeightImage`
(**up-positive** on purpose), `hipCenterXImage`, `noseXImage`, `torsoLengthImage`.
Visibility: `armVisibility`, `legVisibility`, `stanceVisibility`, `torsoVisibility`.

Two things that are easy to get wrong:

- **Sign conventions differ between measurements.** Image y grows downward, so basketball's
  `wristYImage` minimum is the highest hands, while `wristCenterHeightImage` was deliberately
  built up-positive so coaching copy is not a trap. Phase strategies swap `min`/`max` to
  match. Check which one you declared before choosing an extremum.
- **Image plane vs world space.** Golf's measurements are all image-plane on purpose: world
  space rotates with camera-relative body orientation, and down-the-line framing already puts
  toward/away-from-ball and vertical in the image plane.

A new measurement is a pure function of one frame: `({ world, image, side, params })`. No
neighbours, no fps, no index - so no velocity.

## Metric fields

| Field | Notes |
|---|---|
| `name`, `label`, `unit` | `unit` is `'deg' \| 's' \| 'ratio'`. `label` is what the app renders. |
| `phase`, `signal` | Must match a declared phase and frame signal. |
| `visibility` | A 0..1 tracking-quality signal, used to pick the best nearby frame when the phase frame tracks poorly. **Required** unless `unit: 's'` or `baselinePhase` is set; **rejected** when `baselinePhase` is set. Never point it at a geometric signal - `torsoLengthImage` cannot fill this role, `torsoVisibility` can. |
| `baselinePhase` | Makes the metric a difference: `signal(phase) - signal(baselinePhase)`. Golf's `earlyExtension` and `headSway`. |
| `normalizeBy` | A frame signal read at `baselinePhase` that the difference is divided by - golf uses `torsoLengthImage`, so displacements are in torso lengths and survive camera distance. Only meaningful with `baselinePhase`. |
| `holdFrom` | `unit: 's'` only: the phase the duration is measured from. Was hardcoded to `release`. |
| `holdDirection` | `'above'` (default, correct for down-positive signals) or `'below'` (for an up-positive height signal). |
| `tolerance` | `{ tolerance, ceiling, min, max? }`. `ceiling >= tolerance` or load fails. Choose against measured spread. |

## Laterality models

- `dominant_limb` - one side does the work. Basketball. Needs `limbSet`, `signal`, `landmark`.
- `bilateral_symmetric` - no dominant side; margin basis is `not_applicable`, confidence is
  always true. Golf, which measures only centre-line landmarks.
- `stance_handedness` - **declared in the union, still throws.** Not implemented.

There is no model for "two limbs with different roles" (a tennis serve's tossing arm vs racket
arm). ADR 0016 limit 4.

## What `validateSkill` enforces at load time

`skill-registry/src/load.ts` is the boundary that replaced compile-time exhaustiveness. It
throws, naming the skill and the field, on:

- a `frameSignal.fn` not in `MEASUREMENTS`, or a `phase.strategy` not in `STRATEGIES`
- a `phaseOrder` entry that is not a declared phase
- a `metric.phase` not declared, or not in `phaseOrder` (both `coach` and `app` throw on a
  metric they cannot place - at load time is cheaper than mid-attempt)
- a `metric.signal` or `metric.visibility` that is not a declared frame signal
- a metric declaring both `baselinePhase` and `visibility`
- a metric with `unit !== 's'`, no `baselinePhase`, and no `visibility`
- `tolerance.ceiling < tolerance.tolerance`
- a `drillCatalog` entry missing `name`/`why`/`how` (strings) or `fixes` (string array)
- a `referenceView` that is not `coronal` or `sagittal`
- a `validity.armRaiseSignal` that is not a declared frame signal

Every one of these exists because the alternative was a silently wrong number three pipeline
stages downstream. When you add a field, add its check here too.

## Hard limits (ADR 0016)

No derivative signals · no implement tracking · one repetition per clip · limbs symmetric or
one dominant, never differently-roled. Full statement and reasoning:
`docs/decisions/0016-skill-registry-verdict.md` § Scope of the claim.

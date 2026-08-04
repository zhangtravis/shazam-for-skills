# Tolerance bands from declared width, not clip extrema

**Status:** approved, not yet implemented
**Date:** 2026-08-03
**Touches:** `pipeline/src/diff.ts`, `pipeline/src/types.ts`, `content/skills.json`,
`pipeline/test/diff.test.ts`, `devtools/review`
**Related:** #40 (camera angle), #41 (phase detection), #18 (reference generation),
#39 (self-graded attempts), #20 (holdout gate), #21 (cohort bands)

## Problem

`aggregateToleranceBand` (`pipeline/src/diff.ts:12`) builds a band from the raw
`[min, max]` of the reference clips' metric values. Min/max is an extremum
statistic: monotonically non-decreasing in sample size. The band can only ever
widen as clips are added.

That is broken at both ends with nothing good in between:

- **n = 1** produces a zero-width band, so every metric is flagged. Already
  documented at `docs/PIPELINE.md:561` as an expected degenerate outcome.
- **n growing** widens the band monotonically until nothing is ever flagged.

There is no sample size at which min/max is calibrated. It diverges rather than
converges, so adding *good* reference clips makes the band worse — backwards from
how a reference set should behave.

Measured today with two side-view clips, `elbowAngle` gives a band of
`[97.6, 158.6]` — **61° wide**. A band that wide cannot fail anyone.

This is load-bearing. `inBand` feeds the Claude prompt (`coach/src/prompt.ts:47`),
selects what the fallback coach talks about (`coach/src/fallback.ts:21`), and colours
`app/components/MetricRow.tsx`.

`reference-bands/src/rebuildBand.ts:38` already identified the adjacent property:
"min/max have no inverse — a clip folded into a band incrementally could never be
removed." That was solved architecturally (re-derive, never accumulate) while the
statistic underneath was left alone. Non-invertibility and non-convergence are the
same root cause.

### What this spec does NOT fix

The 61° band is **mostly a phase-detection bug**, not a statistics bug.

`real-clip-free-throw-right2` returns `setup: 25, dip: 25` — identical, which is
structurally impossible. `elbowAngle` is read at `setup` and comes out at 158.6°,
a nearly straight arm. Its true setup is around frames 39-45 where the elbow is
flexed to ~74-88°. Filed as **#41**.

Corrected, the three side-view clips would read roughly 97.6, ~85, 105.6 — SD ≈ 10
instead of 33.

**This spec makes bad reference data visible and bounded. #41 fixes the specific bad
data.** Neither substitutes for the other.

## Decisions

Three decisions were taken during design, in this order:

1. **"In band" means coachably different from correct form** — band width comes from
   what magnitude of error is worth telling someone about, not purely from clip
   statistics.
2. **The band centre is the reference clip mean** — clips keep defining the target;
   only the *width* is declared. Six numbers to author instead of twelve, and the
   target improves automatically as #18 adds clips.
3. **MVP: all metrics coach regardless of confidence** — a low-confidence flag is
   computed and stored, but does not gate coaching. Revisit post-MVP.

## Design

### 1. Formula — `pipeline/src/diff.ts`

```
spread     = nClips < 2 ? 0 : sampleSD(values)         // see note on n = 1
halfWidth  = clamp(K * spread, tolerance, ceiling)
range      = [mean - halfWidth, mean + halfWidth]      // then physical clamps
confidence = (K * spread > ceiling || nClips < 3) ? 'low' : 'ok'
```

`K = 1.0`. `mean` remains the centre and `nClips` is unchanged. `range` keeps its
existing shape so no consumer breaks on the field itself.

Three details that are easy to get wrong and must be explicit:

- **`sampleSD` uses the `n − 1` denominator.** At `n = 1` that is `0 / 0`, so the
  formula short-circuits to `spread = 0` *before* dividing. Do not rely on the
  division producing `0`; it produces `NaN`, which would propagate silently through
  `clamp` and poison the band.
- **`nClips < 3` also forces `confidence: 'low'`.** A single clip yields
  `spread = 0` and would otherwise report `'ok'`, which is precisely backwards — one
  clip tells you nothing about spread. Two clips give an SD from a single degree of
  freedom, which is barely better. This is a distinct signal from
  `RebuildResult.belowFloor` (`rebuildBand.ts:80`, default 5): `belowFloor` describes
  the *rebuild*, `confidence` describes an individual *band*.
- **`tolerance <= ceiling` is a config invariant.** Validate on load and throw;
  inverted bounds make `clamp` silently return the wrong bound.

One property per failure mode:

| failure mode | how the formula handles it |
|---|---|
| n = 1 | `spread = 0`, so width falls back to `tolerance`, not zero |
| divergence | width is bounded by `ceiling` |
| bad reference data | surfaces as `confidence: 'low'` rather than a wide band that passes everyone |

**On `K`.** It sets what fraction of correct performers land in band — ~68% at 1.0,
~87% at 1.5, ~95% at 2.0 under a normal distribution. `K = 1.0` was chosen because at
n = 3 min/max happens to land near ±1 SD, so it keeps bands close to today's rather
than silently widening everything. It is conventional, not derived. See Future work.

### 2. Configuration — `content/skills.json`

A new `metricTolerances` block. Data, not TypeScript: coaching assets already live
there (`docs/PIPELINE.md:60`), tolerances are the same kind of thing, and a second
skill then needs no TypeScript change for this part.

| metric | tolerance | ceiling | physical range | basis |
|---|---|---|---|---|
| `elbowAngle` | 10 | 25 | 0-180 | floor ≈ 2.5× the ~4°/frame measured pose noise; ceiling ≈ 2.5× the post-#41 SD (~10) |
| `kneeBend` | 10 | 25 | 0-180 | same angular reasoning |
| `elbowFlare` | 5 | 12 | 0-180 | floor just above its measured SD of 3.05 — the tightest, most trustworthy metric |
| `releaseElbowExtension` | 8 | 20 | 0-180 | floor ≈ 1.6× measured SD of 5.01 |
| `stanceWidthRatio` | 0.15 | 0.35 | ≥ 0 | dimensionless ratio; floor ≈ 17% of the 0.88 mean |
| `followThroughHold` | 0.15 | 0.35 | ≥ 0 | seconds; 0.15s ≈ 4.5 frames at 30fps, and the metric counts whole frames (resolution 0.033s) |

**Only the angular floors are grounded in measurement** (pose noise). The rest were
set by eye against observed SDs. They are defensible starting points, not derived
constants — which is why they are editable data.

**Physical clamps** apply to the final range, not the width, because `mean ± halfWidth`
can produce impossible values. At `K = 1.5` `followThroughHold` computed to
`[-0.03, 0.67]`; a negative hold duration is meaningless. The effect is an asymmetric
band near a boundary, which is correct — all the tolerance should extend upward.

*Note:* at `K = 1.0` with the current clips **no clamp actually fires**
(`followThroughHold` lands at `[0.01, 0.63]`). This is a guard against future data,
not a fix for a live problem.

### 3. Downstream

`ToleranceBand` gains `confidence: 'ok' | 'low'`, computed and stored, **purely
informational for MVP**. No `assessable` field. No changes to `coach/`, `api/`, or
`app/` — all six metrics coach exactly as they do today.

The only surfacing is a confidence badge in `devtools/review`, where the QA signal is
actually useful and costs nothing.

`reference_bands.metrics` is stored JSON, so no migration is needed — but existing
rows lack `confidence` and require a `rebuild-band` run. The re-derivation model
already supports this.

### 4. Testing

Unit tests in `pipeline/test/diff.test.ts`:

- n = 1 → width equals `tolerance` (not zero), and `confidence: 'low'`
- n = 1 → range contains no `NaN` (guards the `0 / 0` short-circuit specifically)
- n = 2 → `confidence: 'low'` even when the two clips agree closely
- tight spread at n ≥ 3 → floors at `tolerance`, `confidence: 'ok'`
- huge spread → caps at `ceiling` **and** sets `confidence: 'low'`
- physical clamp produces an asymmetric range at a boundary
- `tolerance > ceiling` in config → throws on load

Real-clip assertions, per `CLAUDE.md`'s preference for real fixtures over synthetic —
using the three side-view fixtures (`real-clip-free-throw-right`, `-right2`,
`-woman-right`), with the back-view fixture excluded because cross-view pooling is
#40's bug and must not contaminate this:

- `elbowFlare` → `confidence: 'ok'`
- `elbowAngle` → `confidence: 'low'`

The second assertion **inverts once #41 lands**, which makes it a live tripwire on
the phase fix rather than a stale expectation. Note this in the test body.

### Expected effect on current data

| metric | today (min/max) | proposed | change |
|---|---|---|---|
| `elbowAngle` | 60.9 | 50.0 | narrower (→ ~25 once #41 lands) |
| `elbowFlare` | 5.3 | 10.0 | **wider, deliberately** |
| `releaseElbowExtension` | 10.0 | 16.0 | **wider, deliberately** |
| `kneeBend` | 31.6 | 31.7 | unchanged |
| `stanceWidthRatio` | 0.5 | 0.5 | unchanged |
| `followThroughHold` | 0.6 | 0.6 | unchanged |

**This does not uniformly narrow bands, and should not be sold as doing so.** At n = 3,
min/max lands near ±1 SD, so today's widths are *accidentally* reasonable. The problem
was never that they are wrong at n = 3 — it is that they are unprincipled and diverge
as clips are added.

The two that widen are intentional. Clips agreeing within 5.3° on `elbowFlare` does not
mean a user 6° off deserves to be flagged; the tolerance floor encodes "smaller than
this is not coachable."

The value here is structural: n = 1 becomes usable, divergence stops, and one bad clip
cannot blow the band past its ceiling. It buys correctness under growth, not a dramatic
win today.

## Out of scope

- #41 (phase detection) and #40 (camera angle) — separate issues, separate fixes.
- Changing the band centre.
- Per-camera-angle bands. `docs/ARCHITECTURE.md` is explicit: one band per skill.
- Gating coaching on confidence — deferred by decision 3.

## Future work: tuning the band as the reference set grows

### "Accurate" means calibrated, not narrow

A band is accurate when "in band" matches what a coach would say. A narrow band that
flags good shooters is *less* accurate than a wide one that does not. Nothing in the
system currently measures this — closing that gap is the endgame below.

### Mechanically

Edit `metricTolerances` in `content/skills.json`, re-run `rebuild-band`. That is all.
`rebuildBand.ts:38` re-derives from stored extractions rather than accumulating, so
every tuning change is cheap and fully reversible: delete a bad clip's extraction,
re-run, done. **Protect that property** — it is what makes all tuning below low-risk.

### Levers, in order of impact

1. **Fix #41.** Still the largest single win. Today `elbowAngle`'s width is largely
   measuring *when* the pipeline thinks setup happened, not how athletes differ.
   61° → ~25°.
2. **More clips (#18)** — not for the mean, for the SD. Uncertainty in an SD estimate
   is roughly `σ/√(2(n−1))`:

   | n | error in the SD estimate |
   |---|---|
   | 3 | ±50% |
   | 10 | ±24% |
   | 20 | ±16% |
   | 30 | ±13% |

   At n = 3 the spread driving the band is itself ±50%. **The tolerance floors are
   training wheels for small n** and should be lowered toward the measurement-noise
   floor as n grows.
3. **Camera-angle consistency (#40).** Pooling views inflates spread with variance
   that is not form.
4. **Clip provenance.** `rebuildBand.ts` already has the `source` filter and ADR 0011
   says the previous build's user footage cannot define correct form. Rebuilding with
   `source: 'synthetic'` only is a one-flag experiment runnable today.
5. **Robust statistics at scale.** Swap `K × SD` for MAD or a 10th-90th percentile
   band. One bad clip currently moves SD a lot. Only worth doing at n ≥ 15-20 — below
   that a robust estimator discards data that is not there to spare.

### Thresholds to act on

| n | what to do |
|---|---|
| < 10 | Tolerance floors dominate. Do not trust SD. Leave floors as authored. |
| 10-20 | SD becomes meaningful. Re-measure pose noise, start lowering floors toward it. |
| ≥ 20 | Switch to a robust estimator. Consider relaxing or removing ceilings. Cohort bands (#21) become splittable. |
| any | A metric still `low` at n ≥ 20 is not a sample-size problem — see below. |

### The two experiments that would replace judgment with measurement

Everything above is inference. These are measurements.

**Variance decomposition.** Band width currently conflates three things that want
opposite responses:

- genuine between-athlete variation in correct form → *belongs* in the band
- pose-model measurement noise → does not
- pipeline error (phase detection, laterality) → does not, and should be fixed

Separate them by filming **one** athlete doing the same shot ~10 times. Spread across
those reps is measurement + pipeline noise with form held nearly constant. Subtract it
from between-clip spread and what remains is real form variation. That yields a
*derived* tolerance floor instead of a judgment call, for roughly an hour of filming.

**Calibration against a human.** Take ~20 clips, have a coach label each metric
fine / needs-work, then choose tolerances maximising agreement with those labels. This
is the only procedure that makes the band accurate in the sense that matters, and it is
what #20's holdout gate reaches toward. It also settles `K`: fitted rather than
conventional.

### Health signal

The `confidence` flag — unused for MVP — is the tripwire. Metrics flipping `low` → `ok`
as #41 and #18 land means the reference set is genuinely improving. Metrics still `low`
at n = 20 mean the problem is not sample size: those metrics are measuring something the
pipeline cannot reliably see, and the honest response is to drop them from the contract
rather than keep widening.

## Open questions

- `K = 1.0` is conventional. The calibration experiment above is what would fit it.
- Non-angular tolerance floors (`stanceWidthRatio`, `followThroughHold`) are judgment
  against three clips and deserve revisiting once #18 lands.
- Whether physical clamps are worth keeping while inert. Retained as cheap insurance;
  droppable with no effect on current data.

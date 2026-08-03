# 0011. Ship reference generation with no validation gates

**Date:** 2026-07-30
**Status:** Accepted
**Deciders:** Travis

**Partially supersedes [0006](0006-generated-reference-data.md).** That ADR's decision to
generate reference videos stands. Its requirement that *"nothing becomes a tolerance band until
it passes both gates"* does not, for v1. 0006 is deliberately not edited — this repo does not
edit accepted decisions.

## Context

There is no reference data at all. The live database holds zero rows in all four tables and
zero objects in both buckets (`npm run audit-rls --workspace scripts`, 2026-07-30). Without a
`reference_bands` row, nothing can be compared against anything and no attempt can produce
coaching. The whole system has never run end to end.

ADR 0006 specified two gates before a clip may seed a band:

1. A biomechanical gate ([#19](https://github.com/zhangtravis/shazam-for-skills/issues/19))
2. A real-clip holdout ([#20](https://github.com/zhangtravis/shazam-for-skills/issues/20))

Two things happened during design that made both undeliverable for v1.

**The holdout gate lost its input.** It requires real clips that never contribute to a band.
The previous build's four clips were considered and rejected as a source: they are
*user-uploaded* footage, not curated reference material, so they cannot define correct form.
Reference data now starts from scratch. With nothing real to referee against, the gate has no
input.

**The biomechanical gate was the larger part of the remaining work, and does not address the
main risk.** It rejects physically impossible clips — a limb that changes length, a joint that
teleports. It cannot tell a good free throw from a confident-looking bad one, which ADR 0006
already identified as the failure mode only the holdout catches. Every other step in the
pipeline already exists; the gate was most of what was left to build.

The goal of v1 is narrow and worth naming: **see the pipeline run end to end for the first
time.** Prompt to video to landmarks to metrics to band to diff.

## Decision

**v1 generates reference clips and writes tolerance bands with no validation whatsoever.**

- #19 and #20 move to `v2`, with their design work recorded on the issues so it is not
  re-derived.
- Generated clips are written with `video_clips.source = 'synthetic'` (migration `0005`), so
  every unvalidated row is findable and removable in one statement once a validated path lands.
- A band produced this way is a **smoke-test artifact, not a reference.** It must not reach any
  user outside the team, and `STATE.md` says so for as long as it holds.

## Consequences

**Good**

- The system runs end to end for the first time, which nothing else on the board delivers.
- Remaining work is small: steps 3–6 of the driver are what `extractReferencePoses.ts` already
  does. The honest description is "put a generator in front of it."
- No spend and no billing dependency. Veo has no free tier on the Gemini API, but Google Flow
  and AI Studio generate clips free through a browser, and the pipeline cannot tell a
  hand-downloaded mp4 from an API-fetched one. `LocalDirectoryGenerator` is therefore the v1
  path, not a mock.

**Bad, and accepted deliberately**

The risk is sharper than "quality may suffer", because of how bands are built.
`buildToleranceProfile` sets each band's range to raw `[Math.min(...values),
Math.max(...values)]` (`pipeline/src/diff.ts:12`). A single bad clip therefore does not merely
shift the mean — **it defines an endpoint of the range.**

One generated clip with an elbow angle of 40°, against real form of 85–95°, produces a band of
`[40, 95]`. From that point every user passes the elbow check regardless of their mechanics.
The coaching for that metric does not become noisy; **it goes silent, and nothing reports it.**

The opposite degenerate case is already documented in `aggregateToleranceBand`: a band from one
clip has `min === max === mean` and flags essentially every attempt as wrong.

So with no gate:

- One bad clip in a small pool can silently disable a metric's coaching.
- Nothing distinguishes "the user's form is fine" from "the band is broken".
- Human review of the generated clips is the only quality signal that exists.

This is a knowing trade for a first end-to-end run, not an oversight.

## Revisit when

Before any user outside the team receives coaching, or as soon as real reference footage
exists — whichever comes first. Both successors restore grounding:

- [#30](https://github.com/zhangtravis/shazam-for-skills/issues/30) — motion-anchored
  augmentation: pose measured from real footage, models only re-render. ADR 0006 already names
  this the strongest available fix.
- [#36](https://github.com/zhangtravis/shazam-for-skills/issues/36) — harvest reference clips
  from YouTube. ADR 0006 rejected "real footage only" because it does not scale, but that
  assumed *filming athletes*; search plus automated segment detection is harvesting, and the
  scaling argument does not transfer.

Both serve the goal in [#32](https://github.com/zhangtravis/shazam-for-skills/issues/32).

## Alternatives considered

**Keep the biomechanical gate, drop only the holdout.** This was specced in full before being
cut. Rejected because it was the majority of the remaining work while addressing the lesser
risk: it proves a clip is physically possible, never that its form is correct. The design
survives on #19 and is worth reading before that issue is picked up — in particular that it
needs a *robust* statistic (the right upper arm reads 28.3% coefficient of variation but 9.3%
robust CV on real footage, so a naive threshold rejects real humans), that it must use 3D
lengths rather than 2D (projecting away depth sends shoulder-width CV from 3.9% to 61.3% on
side views), and that its thresholds are per-bone anatomical constants requiring no per-skill
configuration at all.

**Keep both gates.** Not available. The holdout needs real clips, and the decision to start
reference data from scratch leaves none.

**Use the previous build's four clips as the holdout.** Rejected: user-uploaded footage cannot
define gold-standard form. It is also the only copy of that footage, and it lives outside this
repo.

**Wait for real footage before generating anything.** Rejected: it leaves the system unable to
run end to end for an unbounded period, which is the one thing v1 is for.

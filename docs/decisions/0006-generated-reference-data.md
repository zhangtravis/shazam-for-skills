# 0006. Generated reference videos for the MVP, behind two validation gates

**Date:** 2026-07-29
**Status:** Accepted
**Deciders:** Travis

## Context

The product intends to ship many sports. Every skill needs reference clips, and the eventual
target is one band-set per demographic cohort (male/female across kids/teens/adults), so six
band-sets per skill. The previous build shipped four clips of one skill from one person, and one
of those four failed extraction.

Reference data acquisition, not compute or architecture, is the binding constraint on breadth.

## Decision

Generate reference videos with a video generation model (Veo) for the MVP, behind a
`ReferenceGenerator` interface so the model is a config choice rather than a rewrite.

**Nothing becomes a tolerance band until it passes both gates:**

1. **Biomechanical gate.** Reject clips failing hard physical constraints: limb-length variance
   across frames, joint-angle rate limits, left/right symmetry, ballistic plausibility. These
   target the specific ways video generation models fail.
2. **Real-clip holdout.** Two to three real clips per skill, used *only* for validation and
   never contributing to a band. A generated reference must land inside the real clips' band to
   be accepted.

Record `video_clips.source` (`'synthetic' | 'real'`) per row so real data can replace generated
data later without a schema migration.

Note: image generation models cannot serve this. `followThroughHold` is measured in seconds, and
phase detection needs temporal continuity. It has to be video.

## Consequences

**Good**

- Breadth stops being gated on filming athletes.
- The whole pipeline can be exercised end to end today.
- The gates are reusable: they are exactly the QA needed for crowdsourced clips later.

**Bad, and accepted deliberately**

- **Bands built from generated clips measure the generator's variance, not human variance.**
  Generative models are mode-seeking, so bands are likely artificially *tight*, which would flag
  real users as out-of-band more often than they should be.
- The product's core claim is coaching grounded in a gold-standard reference. For now the gold
  standard is synthetic. The holdout gate bounds this; it does not eliminate it.
- Nothing catches a plausible-but-subtly-wrong reference automatically. A generated free throw
  with three degrees too little elbow extension passes every physical constraint. The holdout is
  the only defense, and it is only as good as the real clips behind it.

This is a real risk being taken knowingly for MVP speed, not an oversight. It should be revisited
before coaching is shown to users outside the team.

## Alternatives considered, and deferred to v2

**Motion-anchored augmentation.** Real expert clips are the kinematic ground truth; generative
models only re-render them into other camera angles and body types. Pose is measured from the
real source, never from the generated frame. This directly serves both the "anchor one
perspective" and "demographic cohort" goals without inventing biomechanics, and it is the
strongest fix for the bias above. Needs one real seed clip per skill.

**Mocap / graphics synthesis.** Render from public mocap datasets (AMASS, SportsPose) or an SMPL
body model, where joint coordinates are *exactly* known. No pose model is needed to label the
data, so there is zero extraction error. Highest-fidelity bands available; heaviest pipeline to
build.

**Real footage only.** Highest fidelity, no bias, and the reason this decision exists: it does
not scale to many sports with two part-time people.

## Revisit when

Before any user outside the team receives coaching, or as soon as one real seed clip per skill
becomes available, whichever comes first. At that point motion-anchored augmentation supersedes
this.

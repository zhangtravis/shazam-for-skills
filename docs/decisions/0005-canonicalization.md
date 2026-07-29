# 0005. Canonicalize world landmarks instead of grouping by camera angle

**Date:** 2026-07-29
**Status:** Accepted — still sequenced after [0003](0003-laterality-model.md), which lands first
**Deciders:** Travis, Richard

## Context

`reference_bands` holds one tolerance profile per skill, pooling every reference clip regardless
of camera angle. `docs/ARCHITECTURE.md` documents this as a deliberate simplification over the
previous build's per-angle grouping, and honestly flags the risk it accepts.

The simplification is right. What is missing is the reason it is *correct* rather than merely
convenient: today, a clip filmed from behind and a clip filmed from the side produce joint angles
in different frames of reference, and pooling them averages measurements that are not strictly
comparable.

The previous build worked around this by bucketing clips into `back` and `right` groups and
matching an attempt to the nearest one. That shipped an "approximate camera-angle match" caveat
rendered in the production UI, which is a design admitting it does not know the answer.

## Decision

Add a canonicalization stage between landmark extraction and feature extraction: rotate
world-space landmarks into a canonical frame (shoulder line to +X, gravity to +Y) before any
angle is computed.

MediaPipe world landmarks are already metric 3D and roughly hip-centered, so this is linear
algebra over data we already have. It is pure, deterministic, and unit-testable.

This is the "Rotation estimation & alignment" stage in the system design diagram.

## Consequences

**Good**

- Joint angles become genuinely camera-angle-invariant, so pooled bands are justified rather
  than tolerated.
- Removes the need for the app to ever show an "approximate match" caveat.
- Serves the "anchor from one perspective" goal directly: any clip can be expressed in the
  anchor frame.
- Skill-agnostic. There is no basketball in it.

**Bad**

- Adds a stage to a pipeline that currently works, so it must be regression-tested against real
  clips rather than trusted.
- Depends on shoulder and hip landmarks being reliably detected. Degrades on clips where the
  torso is occluded.
- Does not, by itself, solve limb selection. That is [0003](0003-laterality-model.md), which is
  why that lands first.

## What this does not cover

Rendering a reference **video** from an arbitrary camera angle, for side-by-side comparison
against a user's clip filmed from somewhere else. That is novel-view synthesis, it is genuinely
hard, and it is deferred. The MVP keeps a few real camera angles per skill and picks the closest.

Canonicalization solves the measurement half of the 360-degree-skeleton goal. The rendering half
is a separate, later problem.

## Verification

Regression assertion on the existing `pipeline/test/fixtures/real-clip-free-throw-back.json`
fixture: after canonicalization, the back-view clip's metrics should agree with the side-view
clips' metrics far more closely than they do today. If they do not, the stage is wrong and the
test says so.

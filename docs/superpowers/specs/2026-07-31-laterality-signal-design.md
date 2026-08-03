# Laterality: correct signal, honest confidence

**Date:** 2026-07-31
**Issue:** [#9](https://github.com/zhangtravis/shazam-for-skills/issues/9) — reopened
**Status:** Designed — not implemented. Revised after Richard's implementation landed on `main`.
**Author:** Travis (design session with Claude)

Read `docs/decisions/0003-laterality-model.md`, `docs/PIPELINE.md` §4, and
`pipeline/src/laterality.ts` first. ADR 0003's structure is correct and Richard's implementation
of it is sound. This spec changes **which signal the skill config declares**, and adds a
confidence margin. It is an amendment, not a rewrite.

> **This spec was revised.** Its first version proposed a new `sustained_displacement` signal.
> That signal was then measured against a fourth fixture and found **worse** than the
> `excursion` already implemented. The recommendation below is `excursion`. The rejected
> proposal is kept under *Alternatives* because its failure is instructive.

---

## Problem

### 1. The shipped signal resolves back-view clips to the wrong limb

`content/skills.json` declares `signal: "peak_height"`. Measured by running
`resolveLaterality` from `main` against all four real fixtures and a mirrored copy of each:

| signal | score | `back` | `woman-right` |
|---|---|---|---|
| **`peak_height`** (shipped) | **4/8** | **wrong** — R=0.941, L=0.973 | **wrong** — R=0.829, L=0.850 |
| `excursion` | **8/8** | right, margin 0.5% | right, margin 2.1% |
| `angular_velocity` | 4/8 | wrong, margin 54% | wrong, margin 52% |

Confidence-gating — the fix Richard added for the occlusion bug — is correct and necessary, but
it cannot reach this case. On a side view the occluded arm has zero confidently-tracked frames,
so its signal is `-Infinity` and the visible arm wins by walkover; that is the *visibility*
heuristic in a new form, not a kinematic comparison. On the back view both arms measure 0.683
and 0.690 visibility, clear the 0.5 bar, and nothing is filtered — so `peak_height` behaves
exactly as it did before.

### 2. The regression anchor cannot fail

```js
expect(['left', 'right']).toContain(result.side);
expect(result.leftSignal).not.toBe(result.rightSignal);
```

`Side` is a two-value union, so the first assertion is a tautology. All 117 tests pass whichever
limb is chosen. Issue #9's acceptance criterion — *"resolves the **correct** limb"* — is
unverified.

### 3. The fixture set cannot reject a constant

Three of four fixtures are right-handed. `return 'right'` scores 3/4 against the real-clip
assertions.

### 4. The winning signal wins by half a percent

`excursion` resolves the back clip correctly at a **0.5%** margin — the same order as the 0.2%
visibility margin that ADR 0003 and `docs/PIPELINE.md` §4 both describe as a coin flip. It is
correct today with no basis for expecting it to stay correct, and nothing in the return type
lets a caller know how close it was.

---

## Decision

### Signal: `excursion`

One line in `content/skills.json`. No new pipeline code — `excursionSignal` is already
implemented, documented and unit-tested. Takes the real-clip score from 4/8 to 8/8.

### Add a confidence margin, and abstain below a floor

```ts
export interface LateralityResult {
  side: Side;             // unchanged — always populated
  leftSignal: number;
  rightSignal: number;
  /** |r - l| / mean(|r|, |l|). Infinity when one side was never
   *  confidently tracked (the walkover case). NaN when both are -Infinity. */
  margin: number;
  /** margin >= minMargin. Callers decide what to do about `false`. */
  confident: boolean;
}
```

`side` stays populated so every existing caller keeps working. `minMargin` joins
`LateralityConfig`, defaulting to **0.05** — below `excursion`'s worst observed real-clip margin
(0.5% on `back`… which is *already* below 5%, so the back clip would abstain today, and that is
the correct outcome: it means "this clip is too close to call", not "this clip is broken").

Abstention is handled asymmetrically, because the harm is asymmetric:

| caller | on `confident: false` | why |
|---|---|---|
| reference clip | **exclude from band aggregation** | ADR 0003's stated motivation: one mis-sided reference corrupts the only band a skill has |
| user attempt | proceed on `side`, flag low confidence | a wrong attempt affects one user once |

This is the part worth Richard's view. It is orthogonal to which signal wins, and it is the only
part that changes a type.

### Add mirrored fixtures

A pure function over existing fixtures: swap left/right landmark indices, negate world `x` and
image `x`. A right-handed clip mirrored is left-handed **by construction** — ground truth with
no labelling — and it retains the original MediaPipe noise, including the occlusion artefacts
that caused the original bug.

**Honest limit:** mirroring is an exact symmetry, so a clip and its mirror always score
identically. It rejects constants; it does **not** add independent evidence. There are still
four clips.

---

## Testing

1. All 8 cases (4 fixtures × mirrored/not) resolve to the correct limb under `excursion`.
2. The back-clip assertion names the **expected limb** and asserts a margin, replacing the
   tautology.
3. `peak_height` is asserted to fail on `back` — a characterisation test. It documents *why*
   the config declares `excursion`, so nobody silently switches back.
4. `margin` is `Infinity` in the walkover case and finite when both limbs are tracked.
5. `confident` is `false` on `back` (0.5% margin) and `true` on the side-view clips.
6. Degenerate input — no detected frames — does not throw, and reports `confident: false`.

---

## Alternatives considered

**`sustained_displacement` — the fraction of the motion window in which the wrist is above the
shoulder.** This spec's original proposal. It scored 3/3 on the fixtures available at the time,
with margins of 19–29% against `excursion`'s 0.5–2.1%, and it is more robust in principle: a
count over ~60 frames where each frame contributes a binary comparison, rather than a magnitude
read from extreme frames.

It was rejected after Richard's `woman-right` fixture arrived, where it **saturates**: both
wrists sit above the shoulder for 100% of the motion window, giving R=1.00, L=1.00 and zero
margin. `right2` was already at 1.00 vs 0.83, close to the same ceiling. A binary above/below
count has a hard ceiling, and a fourth clip found it.

Worth recording rather than deleting, for two reasons. A continuous variant — time-weighted
height above the reference rather than a binary count — would not saturate and may still be the
better long-term signal; and the episode is the clearest available argument for the mirrored
fixtures and for a fourth clip, since three clips endorsed a signal that a fourth refuted.

**`angular_velocity`.** Implemented, scores 4/8, wrong on both back-view clips by large margins
(52–54%). Confidently wrong, which is the worst failure mode.

**Keep `peak_height` and raise `MIN_VISIBILITY`.** Rejected: on the back clip both arms measure
~0.68, so any threshold that filters one filters both, and the clip resolves to nothing rather
than to the right answer.

---

## Steps that need a human

1. **Richard's view on the abstention model**, since it changes `LateralityResult` and he owns
   ADR 0003's sign-off. Points 1–3 of the fix are mechanical; this one is a design call.
2. **Amend ADR 0003** — its `signal: peak_height` example is now measurably the wrong default.
   The structure it decided is unaffected.

## Open questions

- **Four clips, two shooters, one skill.** `excursion` is measured, not derived; there is no
  physical argument for why range-of-motion should identify a working limb in general. It may
  not survive a fifth clip, exactly as `sustained_displacement` did not survive a fourth.
- **The 0.05 abstention floor is a first value**, chosen to sit above the observed 0.5% failure
  case and below the side-view margins. It is not tuned.
- **`bilateral_symmetric` and `stance_handedness`** remain unimplemented and throw. Nothing
  declares them.

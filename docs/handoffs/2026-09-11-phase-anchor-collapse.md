# Handoff: a phase can collapse onto its own anchor

**Written:** 2026-09-11 · **Status:** FIXED 2026-09-11 · **Area:** `pipeline/src/strategies.ts`

> **Resolved.** Both walks now tolerate one non-improving step
> (`REVERSAL_TOLERANCE_FRAMES = 1` in `pipeline/src/strategies.ts`). The reasoning that
> was in this file now lives in that file's comments, next to the code it constrains;
> this document is kept as the record of how the bug was found, not as the place to
> look up current behaviour. What was settled:
>
> - **`k = 1`**, swept 0..5 over all eleven real clips. 1 is the largest tolerance that
>   changes no phase index on any of them; 2 moves `free-throw-right`'s setup 78 -> 65.
> - **A tolerated step is never itself returned** — `bestIdx` only moves on an improving
>   step, so the walk steps over a one-frame wobble but can never rest on it.
> - **Both walks**, and the mirror was not hypothetical: the time-reversed production
>   series collapses through `nearestLocalExtremumForward` too.
> - **Truncation is still load-bearing.** Full-series smoothing with the tolerance in
>   place still fails all three sharp-V guards — measured, not assumed.
>   - **The fixtures are not the reference extractions.** Nothing moves on the eleven fixtures;
>     recomputing the real sixteen from their stored landmarks shows 7 moving, including three
>     live collapses this repairs. Verify with the new read-only
>     `npm run verify-reference-phases --workspace scripts`, never with the fixture suite alone.
>   - **Bands are not rebuilt.** Only 1 of the 8 band-contributing extractions is affected.
>     `npm run reanalyze-references --workspace scripts` (dry-run by default) does the re-analysis
>     this document's last section calls for; running it is Travis's call.
>
> `SESSION-NOTES.md`'s 2026-09-11 entry has the full table and the drift investigation.

You are picking this up cold. Everything you need is here; you should not need to
re-derive any of it. Read `CLAUDE.md` and `STATE.md` first for repo conventions, then
this file.

## The symptom a user sees

A phase of the movement is reported at exactly the same frame index as the phase it
was located *from*. On the results card that renders as two phases sharing one still,
which reads to the athlete as "the setup phase wasn't detected".

Observed in production on 2026-09-11, basketball free throw:

```
clip        e93f1e53-6103-4083-8fb4-64b1270f8587
extraction  547d2ddb-9af0-492c-9d89-8b1d529b6ea5
key_frames  {"dip":102,"setup":102,"release":117,"followThrough":126}
                     ^^^^^^^^^^^^^^^^^^^^ setup collapsed onto dip
```

It is **data-dependent**. A different attempt recorded minutes later on the same
phone by the same person detected `{"setup":17,"dip":36,...}` correctly. Do not
expect to reproduce it on an arbitrary clip.

This bug is **pre-existing**. It was found while testing the per-phase-coaching work
of 2026-09-11 but predates it; nothing in that branch caused it.

## Where it happens

`pipeline/src/strategies.ts`, in both anchor-relative walks:

- `nearestLocalMaxBackward` — basketball's `setup`, anchored on `dip`
- `nearestLocalExtremumForward` — golf's `top`, `impact`, `finish`

Both have the same shape:

```ts
const searchIdxs = idxs.slice(0, pos + 1);        // or idxs.slice(pos) forward
const smoothed = smooth(values, searchIdxs, window);
let bestIdx = startFrame;
for (...) {
  if (smoothed.get(i)! >= smoothed.get(iNext)!) bestIdx = i;
  else break;                                     // <-- breaks on the FIRST failure
}
return bestIdx;                                   // <-- still the anchor if it never assigned
```

`bestIdx` is seeded to the anchor and the loop `break`s on the first non-improving
step. **If the very first comparison fails, the function returns the anchor
unchanged** — silently, with no warning, producing a plausible-looking frame index
rather than an error.

That single first comparison is the whole fragility. It involves the anchor, and the
anchor's smoothed value can never have the same window shape as its neighbour's.

## Why the obvious fix does not work — verified, do not repeat it

`smooth` (same file) uses a centred window (`SMOOTHING_WINDOW = 9`, `half = 4`) and
clamps at array edges. Because the array handed to it is *truncated at the anchor*,
the anchor sits at an edge and gets a one-sided window while its neighbour gets a
wider one.

The obvious fix is to smooth over the full `idxs` and slice only the search. **This
was tried on 2026-09-11 and it fails.** It reintroduces the regression the truncation
was written to prevent:

```
FAIL pipeline/test/keyEventsSmoothingBoundary.test.ts
  > does not let a sharp V-shaped minimum at release collapse dip onto release
  AssertionError: expected 27 not to be 27
```

The attempt is saved next to this file as
`2026-09-11-failed-full-series-smoothing.patch` — read it for the reasoning that
turned out to be wrong, then do not apply it.

## The real shape of the problem: two mechanisms, one symptom

Truncation does not *cause* the bug in general. It trades one failing clip shape for
another.

| | Clip shape at the anchor | What goes wrong | Which windowing breaks it |
|---|---|---|---|
| `free-throw-woman-right` | **sharp V** at release | a symmetric window genuinely flattens a sharp extremum, so the anchor's smoothed value is not extreme | full-series smoothing |
| `e93f1e53` (2026-09-11) | **plateau** into dip | one-sided window biases the anchor upward by a fraction of a degree | truncated smoothing |

Real numbers for the plateau case — raw `kneeAngle`, walking back from dip at 102:

```
f100  159.19   <- true raw local max; setup belongs here
f101  158.95
f102  156.71   <- dip (the anchor)
```

On raw values the walk would step 102 → 101 → 100 and stop correctly. Truncated
smoothing lifts smoothed(102) marginally above smoothed(101), the first comparison
fails, and `setup` returns 102.

The prior bug was the same collapse at a different anchor: before truncation was
introduced, woman-right produced `setup = dip = release = 88`.

**Conclusion: any pure windowing choice just selects which clip shape gets
misplaced.** The fix has to make the walk tolerant of a single bad comparison, not
pick a better window.

## The approach to implement: hysteresis

Break only after *k* consecutive non-improving steps, rather than the first one. A
one-frame artifact in either direction can then no longer end the walk, while a real
sustained reversal still does.

Open questions that are yours to settle with evidence:

- **What is `k`?** Justify it from the fixtures, not from taste. Note `SMOOTHING_WINDOW`
  is 9 and `half` is 4; a `k` at or above the window half-width probably erases real
  shallow reversals.
- **Does the tolerated run get included in `bestIdx`?** If frames dip then recover,
  the walk should presumably continue past them rather than stop at the last
  improvement before the wobble. Decide deliberately and comment the choice.
- **Both walks or one?** The forward walk has the identical structure. Fixing only the
  backward one leaves a mirror bug live on golf.
- Consider whether hysteresis makes the truncation unnecessary. If the walk is robust
  to a single bad comparison, the truncated window may no longer be load-bearing —
  but that is a claim to prove against `keyEventsSmoothingBoundary.test.ts`, not to
  assume.

## How to verify — this is the part that matters

`pipeline/test/fixtures/` has ten real clips. They are the instrument here; synthetic
tests alone will not tell you whether this works:

```
real-clip-free-throw-right.json      real-clip-free-throw-woman-right.json
real-clip-free-throw-right2.json     real-clip-free-throw-woman-left.json
real-clip-free-throw-right3.json     real-clip-free-throw-woman-left2.json
real-clip-free-throw-back.json       real-clip-free-throw-woman-left3.json
golden-basketball.json               laterality-ground-truth.json
```

Required:

1. **A synthetic test per mechanism** — a plateau-into-anchor case and a sharp-V-at-anchor
   case — each asserting the walk does NOT return the anchor. Watch both fail before
   you fix anything, and put the failing output in your report.
2. **`keyEventsSmoothingBoundary.test.ts` must still pass**, both cases. It is the
   guard for the woman-right regression and it is the test that caught the failed
   attempt.
3. **`golden.test.ts` and the real-clip suites** — if any real-clip phase index moves,
   that is a genuine behavioural change on real data. **Report the old and new index
   per clip per phase. Do not update an expectation silently.**
4. Reproduce against the production clip named above if you can; its landmarks are in
   `pose_extractions` and can be recomputed offline (see "Reproducing" below).

Gates before any commit: `npm test --workspace pipeline` and
`npm run check-state --workspace scripts`. CI is disabled, so nothing else runs them.
Also run `npm test --workspace coach` and `npm test --workspace app` — diffs and
rendering sit downstream of phase indices.

## Reproducing against the production clip, offline

Landmarks are stored, so you can recompute phases without a device or re-extraction:

```ts
import { canonicalizeFrames, resolveLaterality, longestLateralitySegment,
         extractFeatureSeries, detectPhases, inferFpsFromFrames } from 'pipeline';
import { loadSkill } from 'skill-registry';

const { frames } = canonicalizeFrames(extraction.landmarks);
const lat = resolveLaterality(longestLateralitySegment(frames), skill.laterality);
const features = extractFeatureSeries(frames, lat.side, skill);
const phases = detectPhases(features, inferFpsFromFrames(frames), skill);
```

Signal values live at `features[i].values[signalName]` — **not** as direct properties
on the frame. Getting that wrong reads `undefined` for every frame and looks like a
detection failure; it cost time on 2026-09-11.

## The consequence you must not skip

Phase detection feeds reference-band calibration. `docs/ARCHITECTURE.md`'s rule is
that a tolerance band is only meaningful if both numbers came from the same
instrument. If any reference-clip phase index moves, every band measured at that
phase is calibrated to the old index — for basketball that is `elbowAngle` and
`stanceWidthRatio`, both measured at `setup`.

**`npm run rebuild-band` is NOT sufficient on its own.** `reference-bands/src/rebuildBand.ts`
maps `contributing.map((e) => e.features as ContractMetrics)` — it re-derives laterality
confidence from landmarks but takes the *metrics* from the stored column, which were
computed with the old phase detection.

Re-ingest therefore means re-**analysis**, not re-extraction:

1. For each reference `pose_extractions` row, recompute `key_frames` and `features`
   from its stored `landmarks` (the snippet above), and write them back.
2. Then `npm run rebuild-band <skillId>` for each affected skill.

Landmarks are raw instrument output and do not change, so this needs no Xcode, no
simulator and no re-extraction. **The script for step 1 now exists:**
`npm run reanalyze-references --workspace scripts` (dry run by default, `--apply` to
write), and `npm run verify-reference-phases --workspace scripts` is its read-only
counterpart. Neither has been run against production.

Attempt extractions are deliberately *not* re-analysed. Old attempts keep their stored
phases, the same way old `coach_output` rows keep their legacy shape.

## Judgement calls already made, so you do not have to re-litigate them

- Full-series smoothing is rejected (see above, with the failing test).
- The walk's break-on-reversal semantics are the thing being changed; the `pos === -1`
  guard, the `extremum` validation in the strategy wrappers, and `smooth` itself should
  stay as they are unless you have evidence otherwise.
- Comment the *why* at length — this file's existing comments record real bugs, and the
  next person needs to know both failure modes exist, not just the one you fixed.

## If three fixes fail

Stop and question the design rather than trying a fourth. The underlying fragility is
that a phase's placement hinges on one comparison against an anchor whose smoothed
window can never match its neighbour's. If hysteresis does not hold across all ten
real clips, the honest next step is to reconsider anchor-relative walking for these
phases, and that is a conversation with Travis, not a fourth patch.

# Results Feedback Redesign Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the wordy results page with a ghost-skeleton replay (the reference pose drawn over the athlete's own body at the focus phase) plus a cue of 8 words or fewer, with the full breakdown collapsed.

**Architecture:** A pure `ghostPose` in `pipeline/` maps the reference key-frame skeleton into the athlete's image space (anchored at mid-hip, scaled by torso length, mirrored for laterality). The coach gains a short per-phase `cue`. The app gets a `ReplayHero`: the athlete's local video slows and freezes at the focus phase with the ghost drawn over it as React Native views. When the video is gone, it falls back to a still flipbook. `AttemptComparisonCard` is restructured so the hero, cue and button fit in 20 words or fewer, and everything else sits behind "See full breakdown".

**Tech Stack:** TypeScript, Vitest, React Native 0.86 / Expo 57 (`expo-video`, `expo-file-system`, `expo-image`), Anthropic tool-use schema in `coach/`.

**Spec:** `docs/superpowers/specs/2026-09-19-results-feedback-redesign-design.md`

## Global Constraints

- First screen of results: **≤ 20 words** of text (cue ≤ 8, trend ≤ 6, button 4).
- `cue`: **≤ 8 words**. Over budget is nulled with a `console.warn`, and the response is never rejected.
- **Zero new egress.** No reference video, and no full landmark tracks. Only the key-frame landmarks and stills already fetched.
- `pipeline/` stays pure: no filesystem, network or Node-only imports.
- No new native module (no `react-native-svg`). The ghost is drawn with RN `View`s so there is no new EAS build.
- `claude-sonnet-5` rejects a non-default `temperature`, so length is enforced in code, not by sampling.
- Never silently swallow errors: every fallback path logs its reason.
- Agents do not `git commit` or `git push` in this repo. Each task ends at a **checkpoint** where Travis commits.
- Gates before any push: `npm test --workspace pipeline` and `npm run check-state --workspace scripts`.

## Task 0: Preconditions

- [ ] **Step 1:** Runs in the worktree `.claude/worktrees/results-feedback-redesign` (branch `worktree-results-feedback-redesign`, from `9b17b25`), isolated from Travis's uncommitted phone-footage work in the main checkout. The real-clip test uses the committed `dimitrov-rep1` fixture (frames under `results`, 790x480).
- [ ] **Step 2:** Baseline: `npm test --workspace pipeline && npm test --workspace coach && npm test --workspace app`. All must pass before any change.

## File Structure

| File | Responsibility |
|---|---|
| `pipeline/src/ghost.ts` (new) | `ghostPose`: reference key frame mapped into the athlete's image space |
| `pipeline/src/mirror.ts` (modify) | export `MIRROR_PAIRS` for reuse |
| `coach/src/types.ts`, `schema.ts`, `prompt.ts`, `index.ts`, `fallback.ts`, new `cue.ts` | the `cue` field end to end |
| `app/lib/phaseCue.ts` (new) | cue for a phase, with the legacy-row fallback |
| `app/lib/progress.ts` (modify) | `nextFocus` uses `phaseCue` |
| `app/lib/ghostLayout.ts` (new) | pure math: contain-rect, joint to screen point, segment to view style |
| `app/components/GhostSkeleton.tsx` (new) | draws a ghost plus the focus-joint marker |
| `app/lib/replayStore.ts` (new) | attempt id to `{ videoUri, phaseSeekMs }`, persisted in Documents |
| `app/lib/replayPlayback.ts` (new) | pure: playback rate / freeze decision per tick |
| `app/components/ReplayHero.tsx` (new) | video mode, flipbook mode, phase chips |
| `app/components/NextRepCard.tsx`, `PhaseBlock.tsx`, `AttemptComparisonCard.tsx` (modify) | page restructure |
| `app/app/index.tsx` (modify) | save the replay entry at submit |

---

### Task 1: `ghostPose` in pipeline

**Files:**
- Modify: `pipeline/src/mirror.ts` (make `MIRROR_PAIRS` exported)
- Create: `pipeline/src/ghost.ts`
- Modify: `pipeline/src/index.ts` (add `export * from './ghost';`)
- Test: `pipeline/test/ghost.test.ts`

**Interfaces:**
- Produces: `type Point2 = [number, number]`, `MIN_TORSO_HEIGHTS: number`,
  `ghostPose(athlete: Point2[], athleteAspect: number, reference: Point2[], referenceAspect: number, mirror: boolean): Point2[] | null`.
  All points are normalized (0-1) image coordinates. Aspect = width / height. The output is in the athlete's normalized image space.

- [ ] **Step 1: Write the failing tests**

```ts
// pipeline/test/ghost.test.ts
import { describe, expect, it } from 'vitest';
import { ghostPose, type Point2 } from '../src/ghost';
import { LEFT_HIP, LEFT_SHOULDER, LEFT_WRIST, RIGHT_HIP, RIGHT_SHOULDER, RIGHT_WRIST } from '../src/landmarks';
import athleteClip from './fixtures/real-clip-tennis-forehand-dimitrov-rep1.json';
import reference from './fixtures/real-clip-tennis-forehand-ref-0a52c4f9e0.json';

/** A 33-point pose where every point sits at the torso centre except the ones set. */
function pose(overrides: Record<number, Point2>): Point2[] {
  const points: Point2[] = Array.from({ length: 33 }, () => [0.5, 0.5]);
  for (const [i, p] of Object.entries(overrides)) points[Number(i)] = p;
  return points;
}

const athlete = pose({
  [LEFT_SHOULDER]: [0.45, 0.3], [RIGHT_SHOULDER]: [0.55, 0.3],
  [LEFT_HIP]: [0.46, 0.5], [RIGHT_HIP]: [0.54, 0.5],
  [LEFT_WRIST]: [0.3, 0.4], [RIGHT_WRIST]: [0.7, 0.2],
});

function midHip(p: Point2[]): Point2 { return [(p[LEFT_HIP][0] + p[RIGHT_HIP][0]) / 2, (p[LEFT_HIP][1] + p[RIGHT_HIP][1]) / 2]; }

describe('ghostPose', () => {
  it('maps a same-pose reference, shifted and twice the size, exactly onto the athlete', () => {
    const ref = athlete.map(([x, y]) => [0.2 + (x - 0.5) * 2, 0.1 + (y - 0.5) * 2] as Point2);
    const ghost = ghostPose(athlete, 1, ref, 1, false)!;
    ghost.forEach((p, i) => { expect(p[0]).toBeCloseTo(athlete[i][0], 9); expect(p[1]).toBeCloseTo(athlete[i][1], 9); });
  });

  it('accounts for different image aspects (portrait athlete, landscape reference)', () => {
    // Same pose in PIXELS: the reference's x values are compressed by 9/16 / (16/9).
    const athleteAspect = 9 / 16;
    const referenceAspect = 16 / 9;
    const ref = athlete.map(([x, y]) => [x * athleteAspect / referenceAspect, y] as Point2);
    const ghost = ghostPose(athlete, athleteAspect, ref, referenceAspect, false)!;
    ghost.forEach((p, i) => { expect(p[0]).toBeCloseTo(athlete[i][0], 9); expect(p[1]).toBeCloseTo(athlete[i][1], 9); });
  });

  it('mirrors a reference of the opposite side: the hitting wrist lands on the athlete side', () => {
    const mirrored = athlete.map(([x, y]) => [1 - x, y] as Point2);
    // Swap the labels too, as a real opposite-handed player would have them.
    [[LEFT_SHOULDER, RIGHT_SHOULDER], [LEFT_HIP, RIGHT_HIP], [LEFT_WRIST, RIGHT_WRIST]].forEach(([a, b]) => { const t = mirrored[a]; mirrored[a] = mirrored[b]; mirrored[b] = t; });
    const ghost = ghostPose(athlete, 1, mirrored, 1, true)!;
    expect(ghost[RIGHT_WRIST][0]).toBeCloseTo(athlete[RIGHT_WRIST][0], 9);
    expect(ghost[LEFT_WRIST][0]).toBeCloseTo(athlete[LEFT_WRIST][0], 9);
  });

  it('returns null when a torso landmark is missing', () => {
    const broken = athlete.slice(0, RIGHT_HIP); // no RIGHT_HIP
    expect(ghostPose(broken, 1, athlete, 1, false)).toBeNull();
    expect(ghostPose(athlete, 1, broken, 1, false)).toBeNull();
  });

  it('returns null for a degenerate (collapsed) torso', () => {
    const collapsed = pose({});
    expect(ghostPose(athlete, 1, collapsed, 1, false)).toBeNull();
  });

  it('on a real clip vs a real reference: anchors on the mid-hip and matches torso length', () => {
    const toPoints = (frames: Array<{ detected: boolean; image?: number[][] }>): Point2[] => {
      const frame = frames.find((f) => f.detected && f.image)!;
      return frame.image!.map(([x, y]) => [x, y] as Point2);
    };
    const you = toPoints(athleteClip.results as never);
    const ref = toPoints(reference.frames as never);
    const youAspect = athleteClip.width / athleteClip.height; // 790x480, from the fixture itself
    // The reference fixture carries no dimensions; 16:9 is the broadcast source's shape.
    const ghost = ghostPose(you, youAspect, ref, 16 / 9, false)!;
    expect(ghost).not.toBeNull();
    expect(midHip(ghost)[0]).toBeCloseTo(midHip(you)[0], 6);
    expect(midHip(ghost)[1]).toBeCloseTo(midHip(you)[1], 6);
    const torso = (p: Point2[]) => Math.hypot(
      ((p[LEFT_SHOULDER][0] + p[RIGHT_SHOULDER][0]) / 2 - midHip(p)[0]) * youAspect,
      (p[LEFT_SHOULDER][1] + p[RIGHT_SHOULDER][1]) / 2 - midHip(p)[1],
    );
    expect(torso(ghost) / torso(you)).toBeGreaterThan(0.95);
    expect(torso(ghost) / torso(you)).toBeLessThan(1.05);
  });
});
```

- [ ] **Step 2: Run to verify failure.** `npm test --workspace pipeline -- ghost` should FAIL with "Cannot find module '../src/ghost'". If the reference fixture's first detected frame is not a usable pose, choose a different `real-clip-tennis-forehand-ref-*.json` and note which one in the test.

- [ ] **Step 3: Implement**

In `pipeline/src/mirror.ts`, change `const MIRROR_PAIRS` to `export const MIRROR_PAIRS`.

```ts
// pipeline/src/ghost.ts
import { LEFT_HIP, LEFT_SHOULDER, RIGHT_HIP, RIGHT_SHOULDER } from './landmarks';
import { MIRROR_PAIRS } from './mirror';

export type Point2 = [number, number];

/** Torso length (mid-shoulder to mid-hip) below which a pose is too small or
 * collapsed to scale from, in image heights. A real athlete in a usable clip
 * is an order of magnitude taller than this. */
export const MIN_TORSO_HEIGHTS = 0.02;

const TORSO_POINTS = [LEFT_SHOULDER, RIGHT_SHOULDER, LEFT_HIP, RIGHT_HIP];

/**
 * The reference's key-frame skeleton, redrawn on the athlete's body: anchored
 * at the athlete's mid-hip and scaled so the torsos are the same length.
 *
 * Why torso, not full height: phone clips crop or occlude the feet often
 * enough that height is unstable, while shoulders and hips are the most
 * reliably tracked points. Why no rotation fitting: a difference in lean is
 * frequently the flaw itself, so it must stay visible. Null (never a guess)
 * when either torso is missing or degenerate; the caller falls back to stills.
 *
 * Works in "image heights" (x scaled by aspect) so a portrait athlete and a
 * landscape reference compare in real proportions, not normalized ones.
 */
export function ghostPose(
  athlete: Point2[],
  athleteAspect: number,
  reference: Point2[],
  referenceAspect: number,
  mirror: boolean,
): Point2[] | null {
  const you = toHeights(athlete, athleteAspect);
  const ref = mirror ? mirrorPose(toHeights(reference, referenceAspect)) : toHeights(reference, referenceAspect);
  const youTorso = torso(you);
  const refTorso = torso(ref);
  if (!youTorso || !refTorso) return null;
  const scale = youTorso.length / refTorso.length;
  return ref.map(([x, y]) => [
    (youTorso.hip[0] + (x - refTorso.hip[0]) * scale) / athleteAspect,
    youTorso.hip[1] + (y - refTorso.hip[1]) * scale,
  ]);
}

function toHeights(points: Point2[], aspect: number): Point2[] {
  return points.map(([x, y]) => [x * aspect, y]);
}

/** Reflect across a vertical axis and swap every left/right pair, so the
 * mirrored body's "right wrist" is still labelled right. The axis position
 * is irrelevant: the hip anchor removes any translation. */
function mirrorPose(points: Point2[]): Point2[] {
  const out = points.map(([x, y]) => [-x, y] as Point2);
  for (const [a, b] of MIRROR_PAIRS) {
    if (a < out.length && b < out.length) [out[a], out[b]] = [out[b], out[a]];
  }
  return out;
}

function torso(points: Point2[]): { hip: Point2; length: number } | null {
  if (TORSO_POINTS.some((i) => !points[i] || !Number.isFinite(points[i][0]) || !Number.isFinite(points[i][1]))) return null;
  const hip: Point2 = [(points[LEFT_HIP][0] + points[RIGHT_HIP][0]) / 2, (points[LEFT_HIP][1] + points[RIGHT_HIP][1]) / 2];
  const shoulder: Point2 = [(points[LEFT_SHOULDER][0] + points[RIGHT_SHOULDER][0]) / 2, (points[LEFT_SHOULDER][1] + points[RIGHT_SHOULDER][1]) / 2];
  const length = Math.hypot(shoulder[0] - hip[0], shoulder[1] - hip[1]);
  return length < MIN_TORSO_HEIGHTS ? null : { hip, length };
}
```

Add `export * from './ghost';` to `pipeline/src/index.ts`.

- [ ] **Step 4: Verify.** `npm test --workspace pipeline` should show all passing, including 6 new tests.
- [ ] **Step 5: Checkpoint.** Hand to Travis to commit: `feat(pipeline): ghostPose maps the reference key frame onto the athlete's body`.

---

### Task 2: Coach `cue` field

**Files:**
- Create: `coach/src/cue.ts`
- Modify: `coach/src/types.ts` (`PhaseFeedback`), `coach/src/schema.ts`, `coach/src/prompt.ts`, `coach/src/index.ts` (`parseResult`), `coach/src/fallback.ts`
- Test: `coach/test/cue.test.ts`, plus assertions added to `coach/test/generateFeedback.test.ts` and `coach/test/fallback.test.ts`

**Interfaces:**
- Produces: `PhaseFeedback.cue?: string | null` (absent on pre-2026-09-19 rows), `CUE_MAX_WORDS = 8`, `cueWithinBudget(cue: string | null | undefined, phase: string): string | null`.

- [ ] **Step 1: Write the failing tests**

```ts
// coach/test/cue.test.ts
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CUE_MAX_WORDS, cueWithinBudget } from '../src/cue';

afterEach(() => vi.restoreAllMocks());

describe('cueWithinBudget', () => {
  it('keeps a cue at the budget, trimmed', () => {
    expect(cueWithinBudget('  Drive the elbow up before contact  ', 'contact')).toBe('Drive the elbow up before contact');
    expect(cueWithinBudget('one two three four five six seven eight', 'contact')).toBe('one two three four five six seven eight');
  });
  it('nulls an over-budget cue and says so', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(cueWithinBudget('one two three four five six seven eight nine', 'finish')).toBeNull();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('finish'));
  });
  it('treats null, undefined and blank as no cue, silently', () => {
    const warn = vi.spyOn(console, 'warn');
    expect(cueWithinBudget(null, 'ready')).toBeNull();
    expect(cueWithinBudget(undefined, 'ready')).toBeNull();
    expect(cueWithinBudget('   ', 'ready')).toBeNull();
    expect(warn).not.toHaveBeenCalled();
  });
  it('budget is eight words', () => expect(CUE_MAX_WORDS).toBe(8));
});
```

In `coach/test/generateFeedback.test.ts`, extend the existing stub-model phase objects with `cue` and add:

```ts
it('passes a within-budget cue through and nulls an over-budget one', async () => {
  // Build the stub response the way the neighbouring tests do, with phase A
  // cue 'Keep the elbow high' and phase B cue of 12 words.
  // expect(out.perPhaseFeedback[A]?.cue).toBe('Keep the elbow high');
  // expect(out.perPhaseFeedback[B]?.cue).toBeNull();
});
```

The implementer must write this test against the file's existing stub helper (read it first). The two `expect` lines above are the required assertions.

In `coach/test/fallback.test.ts` add: every phase in `fallbackCoaching(...)` output has `cue === null`.

- [ ] **Step 2: Run to verify failure.** `npm test --workspace coach` should FAIL on the missing module and missing `cue`.

- [ ] **Step 3: Implement**

```ts
// coach/src/cue.ts
/** The results page's first screen has a 20-word budget, and the cue is the
 * biggest line on it. Enforced here because the model cannot be sampled
 * shorter (claude-sonnet-5 rejects a non-default temperature). */
export const CUE_MAX_WORDS = 8;

/** The cue if it fits the budget, else null. Over budget is warned, not
 * thrown: rejecting a whole good response over one long line would degrade
 * the athlete to fallback text, and the app already derives a cue from
 * correction / workOnNext when this is null. */
export function cueWithinBudget(cue: string | null | undefined, phase: string): string | null {
  const trimmed = cue?.trim() ?? '';
  if (!trimmed) return null;
  const words = trimmed.split(/\s+/).length;
  if (words > CUE_MAX_WORDS) {
    console.warn(`[coach] phase "${phase}" cue is ${words} words (max ${CUE_MAX_WORDS}) - dropping it: "${trimmed}"`);
    return null;
  }
  return trimmed;
}
```

`coach/src/types.ts`, in `PhaseFeedback` after `workOnNext`:

```ts
  /** At most CUE_MAX_WORDS words: the one thing to feel on the next rep in
   * this phase (the correction, compressed; or workOnNext on a clean phase).
   * Null when over budget or nothing to cue. Absent on rows written before
   * 2026-09-19; the app derives one from correction/workOnNext then. */
  cue?: string | null;
```

`coach/src/schema.ts`: add `cue: { anyOf: [{ type: 'string' }, { type: 'null' }] },` to the phase `properties`, and add `'cue'` to `required`. It is nullable, not omitted, for the same `strict: true` reason as its neighbours.

`coach/src/prompt.ts`: after the `correction:` bullet (line ~35), add:

```
- cue: at most 8 words, imperative, what to FEEL on the very next rep in this phase - the correction compressed on a phase with an out-of-band metric, the workOnNext compressed on a clean one. "Drive the elbow up before contact", not "Your elbow angle at contact should increase". Null only when correction and workOnNext are both null. It is read mid-session between reps, so every word must earn its place.
```

`coach/src/index.ts` `parseResult`: add `cue: string | null` to the `rawPhases` element type, and in the `perPhaseFeedback[p.phase] = {...}` object add:

```ts
      cue: cueWithinBudget(p.cue, p.phase),
```

`coach/src/fallback.ts`: add `cue: null,` to both `perPhaseFeedback[group.phase]` objects. Deterministic text has no feel-cue to give, and the app derives one from `correction`.

Also update `coach/test/prompt.test.ts` if it snapshots the schema's `required` list.

- [ ] **Step 4: Verify.** `npm test --workspace coach` should all pass. `npm test --workspace pipeline` should all pass.
- [ ] **Step 5: Checkpoint.** `feat(coach): per-phase cue of at most 8 words for the results first screen`. Note that `coach_output` is a JSON column, so no migration is needed. Confirm with `grep -rn "coach_output" supabase/migrations | head`.

---

### Task 3: App cue derivation

**Files:**
- Modify: `app/lib/api.ts:256` (`PhaseFeedback` is re-declared there on purpose, because `app/` must not depend on `coach`): add `cue?: string | null` with the same doc comment as in coach
- Create: `app/lib/phaseCue.ts`
- Modify: `app/lib/progress.ts` (`nextFocus`)
- Test: `app/lib/phaseCue.test.ts`, and `app/lib/progress.test.ts` (add a case)

**Interfaces:**
- Produces: `phaseCue(feedback: PhaseFeedback | undefined): string | null`.
- `NextFocus.cue` now comes from `phaseCue`.

- [ ] **Step 1: Failing tests**

```ts
// app/lib/phaseCue.test.ts
import { describe, expect, it } from 'vitest';
import { phaseCue } from './phaseCue';

const base = { severity: 'major', headline: 'h', observation: 'o', whyItMatters: 'w', correction: null, keepDoing: null, workOnNext: null, priorityJoint: null } as const;

describe('phaseCue', () => {
  it('prefers the coach cue', () => expect(phaseCue({ ...base, cue: 'Elbow up early', correction: 'Long text. More.' })).toBe('Elbow up early'));
  it('falls back to the first sentence of correction on a legacy row', () =>
    expect(phaseCue({ ...base, correction: 'Punch the elbow through. Then relax the wrist.' })).toBe('Punch the elbow through.'));
  it('falls back to workOnNext on a clean legacy row', () =>
    expect(phaseCue({ ...base, severity: 'good', workOnNext: 'Stay tall at finish! Keep it.' })).toBe('Stay tall at finish!'));
  it('uses the fallback when the cue was nulled for length', () =>
    expect(phaseCue({ ...base, cue: null, correction: 'Load the hips.' })).toBe('Load the hips.'));
  it('is null with nothing to say, or no feedback', () => {
    expect(phaseCue({ ...base })).toBeNull();
    expect(phaseCue(undefined)).toBeNull();
  });
});
```

In `progress.test.ts`, add: a `fix` focus whose phase feedback has `cue: 'Elbow up early'` yields `focus.cue === 'Elbow up early'`.

- [ ] **Step 2:** `npm test --workspace app -- phaseCue progress` should FAIL.

- [ ] **Step 3: Implement**

```ts
// app/lib/phaseCue.ts
import type { PhaseFeedback } from './api';

/** The one line to take into the next rep for a phase. The coach's own
 * `cue` when it wrote one within budget; otherwise, for rows written before
 * 2026-09-19 or a cue nulled for length, the first sentence of the longer
 * correction / workOnNext, so an older attempt still gets a short first
 * screen instead of a paragraph. */
export function phaseCue(feedback: PhaseFeedback | undefined): string | null {
  if (!feedback) return null;
  if (feedback.cue) return feedback.cue;
  const long = feedback.correction ?? feedback.workOnNext ?? null;
  return long ? firstSentence(long) : null;
}

function firstSentence(text: string): string {
  const match = text.trim().match(/^.*?[.!?](?=\s|$)/);
  return match ? match[0] : text.trim();
}
```

`progress.ts` `nextFocus`: replace `cue: feedback?.[diff.phase]?.correction ?? null` with `cue: phaseCue(feedback?.[diff.phase])`, and replace `cue: feedback![refinePhase]!.workOnNext ?? null` with `cue: phaseCue(feedback![refinePhase])`. Update the `NextFocus.cue` doc comment to say "see phaseCue".

- [ ] **Step 4:** `npm test --workspace app` should all pass.
- [ ] **Step 5: Checkpoint.** `feat(app): a short cue per phase, derived for older rows`.

---

### Task 4: Ghost drawing (layout math + component)

**Files:**
- Create: `app/lib/ghostLayout.ts`, `app/components/GhostSkeleton.tsx`
- Test: `app/lib/ghostLayout.test.ts`, `app/components/GhostSkeleton.test.tsx`

**Interfaces:**
- Consumes: `ghostPose`, `Point2`, `POSE_CONNECTIONS`, `JOINT_TO_LANDMARKS` from `pipeline`.
- Produces:
  - `containRect(box: { width: number; height: number }, contentAspect: number): { x: number; y: number; width: number; height: number }`
  - `toScreen(p: Point2, rect: ReturnType<typeof containRect>): Point2`
  - `segmentStyle(from: Point2, to: Point2, thickness: number): { left: number; top: number; width: number; height: number; transform: [{ rotate: string }] }`
  - `focusJointIndex(joint: string | null, side: 'left' | 'right' | null): number | null`
  - `<GhostSkeleton athlete={Point2[]} ghost={Point2[]} rect={...} focusJoint={string|null} side={'left'|'right'|null} severityColor={string} />`

- [ ] **Step 1: Failing tests**

```ts
// app/lib/ghostLayout.test.ts
import { describe, expect, it } from 'vitest';
import { containRect, focusJointIndex, segmentStyle, toScreen } from './ghostLayout';

describe('containRect', () => {
  it('letterboxes a landscape video in a portrait box', () =>
    expect(containRect({ width: 300, height: 400 }, 16 / 9)).toEqual({ x: 0, y: (400 - 300 * 9 / 16) / 2, width: 300, height: 300 * 9 / 16 }));
  it('pillarboxes a portrait video in a square box', () =>
    expect(containRect({ width: 400, height: 400 }, 9 / 16)).toEqual({ x: (400 - 400 * 9 / 16) / 2, y: 0, width: 400 * 9 / 16, height: 400 }));
});

describe('toScreen', () => {
  it('maps normalized coords into the content rect', () =>
    expect(toScreen([0.5, 1], { x: 10, y: 20, width: 100, height: 200 })).toEqual([60, 220]));
});

describe('segmentStyle', () => {
  it('centres a horizontal bar on its midpoint with no rotation', () => {
    const s = segmentStyle([0, 10], [100, 10], 4);
    expect(s).toEqual({ left: 0, top: 8, width: 100, height: 4, transform: [{ rotate: '0deg' }] });
  });
  it('rotates a vertical bar 90 degrees about its centre', () => {
    const s = segmentStyle([50, 0], [50, 100], 2);
    expect(s.width).toBeCloseTo(100);
    expect(s.left).toBeCloseTo(0);   // midpoint x 50 minus half length 50
    expect(s.top).toBeCloseTo(49);   // midpoint y 50 minus half thickness 1
    expect(s.transform[0].rotate).toBe('90deg');
  });
});

describe('focusJointIndex', () => {
  it('picks the athlete side of a joint pair', () => {
    expect(focusJointIndex('elbow', 'right')).toBe(14);
    expect(focusJointIndex('elbow', 'left')).toBe(13);
  });
  it('is null without a joint or a side', () => {
    expect(focusJointIndex(null, 'right')).toBeNull();
    expect(focusJointIndex('elbow', null)).toBeNull();
  });
});
```

```tsx
// app/components/GhostSkeleton.test.tsx
// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { POSE_CONNECTIONS } from 'pipeline';
import GhostSkeleton from './GhostSkeleton';

afterEach(cleanup);
const pts = Array.from({ length: 33 }, (_, i) => [0.3 + i / 100, 0.3 + i / 100] as [number, number]);

it('draws one bar per pose connection plus the focus marker pair and arrow', () => {
  render(<GhostSkeleton athlete={pts} ghost={pts.map(([x, y]) => [x + 0.05, y] as [number, number])} rect={{ x: 0, y: 0, width: 300, height: 400 }} focusJoint="elbow" side="right" severityColor="#B53D37" />);
  expect(screen.getAllByTestId('ghost-bone')).toHaveLength(POSE_CONNECTIONS.length);
  expect(screen.getByTestId('focus-you')).toBeTruthy();
  expect(screen.getByTestId('focus-target')).toBeTruthy();
  expect(screen.getByTestId('focus-arrow')).toBeTruthy();
});

it('draws no focus marker on a clean phase', () => {
  render(<GhostSkeleton athlete={pts} ghost={pts} rect={{ x: 0, y: 0, width: 300, height: 400 }} focusJoint={null} side="right" severityColor="#B53D37" />);
  expect(screen.queryByTestId('focus-you')).toBeNull();
});
```

- [ ] **Step 2:** `npm test --workspace app -- ghost` should FAIL.

- [ ] **Step 3: Implement**

```ts
// app/lib/ghostLayout.ts
import { JOINT_TO_LANDMARKS, type Point2 } from 'pipeline';

export interface Rect { x: number; y: number; width: number; height: number }

/** Where `contentFit="contain"` actually paints content of this aspect
 * inside the box. The ghost must land on the athlete's pixels, not the
 * letterbox bars. */
export function containRect(box: { width: number; height: number }, contentAspect: number): Rect {
  const boxAspect = box.width / box.height;
  if (contentAspect > boxAspect) {
    const height = box.width / contentAspect;
    return { x: 0, y: (box.height - height) / 2, width: box.width, height };
  }
  const width = box.height * contentAspect;
  return { x: (box.width - width) / 2, y: 0, width, height: box.height };
}

export function toScreen([x, y]: Point2, rect: Rect): Point2 {
  return [rect.x + x * rect.width, rect.y + y * rect.height];
}

/** A bone as an absolutely positioned View: laid out horizontally, centred
 * on the segment's midpoint, then rotated about its own centre (RN's
 * default transform origin). Views rather than react-native-svg: a new
 * native module means a new EAS build, and Views also render on web. */
export function segmentStyle(from: Point2, to: Point2, thickness: number) {
  const dx = to[0] - from[0];
  const dy = to[1] - from[1];
  const length = Math.hypot(dx, dy);
  const mid: Point2 = [(from[0] + to[0]) / 2, (from[1] + to[1]) / 2];
  return {
    left: mid[0] - length / 2,
    top: mid[1] - thickness / 2,
    width: length,
    height: thickness,
    transform: [{ rotate: `${(Math.atan2(dy, dx) * 180) / Math.PI}deg` }] as [{ rotate: string }],
  };
}

/** Landmark index of the flagged joint on the ATHLETE's side. The ghost was
 * mirrored to the athlete's side by ghostPose, so one index serves both. */
export function focusJointIndex(joint: string | null, side: 'left' | 'right' | null): number | null {
  if (!joint || !side) return null;
  const pair = JOINT_TO_LANDMARKS[joint];
  if (!pair) {
    console.error(`[ghostLayout] no landmark mapping for joint "${joint}"`);
    return null;
  }
  return side === 'right' ? pair[1] : pair[0];
}
```

```tsx
// app/components/GhostSkeleton.tsx
import { StyleSheet, View } from 'react-native';
import { POSE_CONNECTIONS, type Point2 } from 'pipeline';
import { focusJointIndex, segmentStyle, toScreen, type Rect } from '../lib/ghostLayout';
import { colors } from '../theme';

const BONE_THICKNESS = 3;
const MARKER_SIZE = 14;

/**
 * The reference's pose drawn over the athlete: accent-coloured bones, and on
 * a flagged phase two dots at the focus joint (yours in the severity colour,
 * the target in accent) joined by a bar. The gap between those two dots is
 * the whole feedback; the cue under the video names it.
 */
export default function GhostSkeleton({ athlete, ghost, rect, focusJoint, side, severityColor }: {
  athlete: Point2[]; ghost: Point2[]; rect: Rect; focusJoint: string | null; side: 'left' | 'right' | null; severityColor: string;
}) {
  const screenGhost = ghost.map((p) => toScreen(p, rect));
  const focus = focusJointIndex(focusJoint, side);
  const you = focus !== null && athlete[focus] ? toScreen(athlete[focus], rect) : null;
  const target = focus !== null ? screenGhost[focus] : null;
  return (
    <View pointerEvents="none" style={StyleSheet.absoluteFill}>
      {POSE_CONNECTIONS.map(([a, b]) => (
        <View key={`${a}-${b}`} testID="ghost-bone" style={[styles.bone, segmentStyle(screenGhost[a], screenGhost[b], BONE_THICKNESS)]} />
      ))}
      {you && target && (
        <>
          <View testID="focus-arrow" style={[styles.arrow, segmentStyle(you, target, 2)]} />
          <View testID="focus-you" style={[styles.marker, { left: you[0] - MARKER_SIZE / 2, top: you[1] - MARKER_SIZE / 2, backgroundColor: severityColor }]} />
          <View testID="focus-target" style={[styles.marker, styles.target, { left: target[0] - MARKER_SIZE / 2, top: target[1] - MARKER_SIZE / 2 }]} />
        </>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  bone: { position: 'absolute', backgroundColor: colors.accent, opacity: 0.75, borderRadius: BONE_THICKNESS / 2 },
  arrow: { position: 'absolute', backgroundColor: colors.onInk, opacity: 0.9 },
  marker: { position: 'absolute', width: MARKER_SIZE, height: MARKER_SIZE, borderRadius: MARKER_SIZE / 2, borderWidth: 2, borderColor: colors.onInk },
  target: { backgroundColor: colors.accent },
});
```

Check `pipeline/src/index.ts` exports `POSE_CONNECTIONS` and `JOINT_TO_LANDMARKS` (it does, via `export * from './overlay'`).

- [ ] **Step 4:** `npm test --workspace app` should all pass.
- [ ] **Step 5: Checkpoint.** `feat(app): draw the reference ghost and focus-joint gap over the athlete`.

---

### Task 5: Replay store + saving it at submit

**Files:**
- Create: `app/lib/replayStore.ts`
- Modify: `app/app/index.tsx` (after `extractPhaseStills`, around line 414)
- Test: `app/lib/replayStore.test.ts`

**Interfaces:**
- Produces: `interface ReplayEntry { videoUri: string; phaseSeekMs: Record<string, number>; savedAt: number }`, `MAX_REPLAYS = 50`, `saveReplay(attemptId: string, entry: Omit<ReplayEntry, 'savedAt'>): void`, `readReplay(attemptId: string): ReplayEntry | null`. `readReplay` returns null when the video file no longer exists.

- [ ] **Step 1: Failing tests.** Mock `expo-file-system` the way `app/lib/skillPreference.test.ts` does (read that file first and copy its mock). Cases:
  1. `saveReplay` then `readReplay` round-trips `videoUri` and `phaseSeekMs`.
  2. `readReplay` returns null and `console.warn`s when the video `File(...).exists` is false.
  3. Saving `MAX_REPLAYS + 1` entries drops the oldest (by `savedAt`).
  4. A corrupt JSON file makes `readReplay` return null with a `console.warn`, and does not throw.
  5. `readReplay('unknown')` returns null with no warning.

- [ ] **Step 2:** `npm test --workspace app -- replayStore` should FAIL.

- [ ] **Step 3: Implement**

```ts
// app/lib/replayStore.ts
import { File, Paths } from 'expo-file-system';

/** Which local video belongs to which attempt, and where each phase's key
 * frame sits in it, so the results page can replay the athlete's own clip.
 * The video itself never leaves the phone (ADR 0014/0015); this is only the
 * index to it. Same small-JSON-in-Documents pattern as skillPreference.ts.
 * Seek times come from the exact stillSeekMs values the stills were grabbed
 * at, so the frozen replay frame and the still are the same instant. */
export interface ReplayEntry { videoUri: string; phaseSeekMs: Record<string, number>; savedAt: number }

/** Bounded so the index cannot grow forever. Entries beyond this are
 * attempts old enough that their flipbook fallback is fine. */
export const MAX_REPLAYS = 50;
const REPLAY_FILE = 'replays.json';

function indexFile(): File { return new File(Paths.document, REPLAY_FILE); }

function readIndex(): Record<string, ReplayEntry> {
  try {
    const file = indexFile();
    if (!file.exists) return {};
    const parsed: unknown = JSON.parse(file.textSync());
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, ReplayEntry>) : {};
  } catch (err) {
    console.warn('[replayStore] could not read the replay index; replays fall back to stills:', err);
    return {};
  }
}

export function saveReplay(attemptId: string, entry: Omit<ReplayEntry, 'savedAt'>): void {
  try {
    const index = readIndex();
    index[attemptId] = { ...entry, savedAt: Date.now() };
    const kept = Object.entries(index).sort(([, a], [, b]) => b.savedAt - a.savedAt).slice(0, MAX_REPLAYS);
    indexFile().write(JSON.stringify(Object.fromEntries(kept)));
  } catch (err) {
    console.warn(`[replayStore] could not save the replay for ${attemptId}; its results will show stills:`, err);
  }
}

export function readReplay(attemptId: string): ReplayEntry | null {
  const entry = readIndex()[attemptId];
  if (!entry) return null;
  try {
    if (!new File(entry.videoUri).exists) {
      console.warn(`[replayStore] video for ${attemptId} is gone (${entry.videoUri}); showing stills`);
      return null;
    }
  } catch (err) {
    console.warn(`[replayStore] could not check the video for ${attemptId}:`, err);
    return null;
  }
  return entry;
}
```

In `app/app/index.tsx`, directly after `const localStills = await extractPhaseStills(videoUri, frames, analysis.phases);`:

```ts
      // Index the local clip for the results replay. The same stillSeekMs as
      // the stills, so the frozen frame is the exact instant the still shows.
      saveReplay(attemptId, {
        videoUri,
        phaseSeekMs: Object.fromEntries(Object.entries(analysis.phases).map(([phase, frameIndex]) => [phase, stillSeekMs(frames, frameIndex)])),
      });
```

Import `saveReplay` from `../lib/replayStore` and `stillSeekMs` from `pipeline`. `Phases` is `Record<Phase, number>` (`pipeline/src/types.ts:44`), so every entry is a real frame index.

- [ ] **Step 4:** `npm test --workspace app` should all pass.
- [ ] **Step 5: Checkpoint.** `feat(app): remember which local clip belongs to each attempt`.

---

### Task 6: `ReplayHero`

**Files:**
- Create: `app/lib/replayPlayback.ts`, `app/components/ReplayHero.tsx`
- Test: `app/lib/replayPlayback.test.ts`, `app/components/ReplayHero.test.tsx`

**Interfaces:**
- Consumes: `readReplay` (Task 5), `ghostPose` (Task 1), `GhostSkeleton` + `containRect` (Task 4), `phaseCue` (Task 3), `ReferenceFrames` / `getAttemptFrames` / `getReferenceFrames` (`app/lib/api.ts`).
- Produces:
  - `SLOWDOWN_WINDOW_MS = 600`, `SLOW_RATE = 0.25`
  - `playbackStep(currentMs: number, focusMs: number): { rate: number; freeze: boolean }`
  - `<ReplayHero attemptId phaseOrder focusPhase feedback athleteFrames referenceFrames athleteSide stillUrls />`

- [ ] **Step 1: Failing tests**

```ts
// app/lib/replayPlayback.test.ts
import { describe, expect, it } from 'vitest';
import { playbackStep, SLOW_RATE, SLOWDOWN_WINDOW_MS } from './replayPlayback';

describe('playbackStep', () => {
  it('plays at normal speed well before the focus frame', () => expect(playbackStep(0, 2000)).toEqual({ rate: 1, freeze: false }));
  it('slows inside the window before the focus frame', () => expect(playbackStep(2000 - SLOWDOWN_WINDOW_MS + 1, 2000)).toEqual({ rate: SLOW_RATE, freeze: false }));
  it('freezes at or past the focus frame', () => {
    expect(playbackStep(2000, 2000)).toEqual({ rate: SLOW_RATE, freeze: true });
    expect(playbackStep(2040, 2000)).toEqual({ rate: SLOW_RATE, freeze: true });
  });
});
```

`ReplayHero.test.tsx` (jsdom). Mock `expo-video` (`useVideoPlayer` returns `{ play, pause, currentTime: 0, playbackRate: 1, muted: false, addListener: () => ({ remove() {} }) }` and `VideoView` renders `<div data-testid="video" />`), mock `expo-image` as in `results.test.tsx`, and mock `../lib/replayStore`. Cases:
1. With `readReplay` returning an entry, it renders `video` and no flipbook still.
2. With `readReplay` returning null, it renders the focus phase's still (`alt="YOU phase frame"` or similar) and no `video`.
3. Chips: one per phase in `phaseOrder`, labelled with `skillLabel(phase)`. The focus chip is `accessibilityState.selected`. Pressing another chip selects it.
4. Once frozen/selected, the cue text for the selected phase (`phaseCue`) is shown.
5. When `ghostPose` would return null (pass athlete frames missing the hips), no `ghost-bone` renders and `console.warn` is called with the attempt id.

- [ ] **Step 2:** `npm test --workspace app -- replay` should FAIL.

- [ ] **Step 3: Implement**

```ts
// app/lib/replayPlayback.ts
/** How long before the focus frame the replay drops to slow motion: about
 * two thirds of a second, enough to see the motion arrive at the frame
 * rather than jump to it. */
export const SLOWDOWN_WINDOW_MS = 600;
export const SLOW_RATE = 0.25;

export function playbackStep(currentMs: number, focusMs: number): { rate: number; freeze: boolean } {
  if (currentMs >= focusMs) return { rate: SLOW_RATE, freeze: true };
  if (currentMs > focusMs - SLOWDOWN_WINDOW_MS) return { rate: SLOW_RATE, freeze: false };
  return { rate: 1, freeze: false };
}
```

`app/components/ReplayHero.tsx`. Build it with these parts (keep each function under about 30 lines, splitting `VideoReplay` and `FlipbookReplay` into their own components in the same file):

- `ReplayHero` (container): `const replay = useMemo(() => readReplay(attemptId), [attemptId])`. It holds `selectedPhase` state (initial `focusPhase ?? phaseOrder[0]`) and `frozen` state. It renders the mode component, then `<PhaseChips>`, then the cue line `phaseCue(feedback[selectedPhase])` (styled `type.headline`, 19pt). The cue shows only when `frozen || mode === 'flipbook'`.
- **Ghost computation (shared):**
  ```ts
  function ghostFor(phase: string, athleteFrames: ReferenceFrames | null, referenceFrames: ReferenceFrames | null, athleteAspect: number | null, referenceAspect: number, attemptId: string): Point2[] | null {
    const you = athleteFrames?.frames[phase];
    const ref = referenceFrames?.frames[phase];
    if (!you || !ref || athleteAspect === null) return null;
    const ghost = ghostPose(you, athleteAspect, ref, referenceAspect, referenceFrames!.side !== athleteFrames!.side);
    if (!ghost) console.warn(`[ReplayHero] no ghost for ${attemptId} phase ${phase}: torso landmarks missing or degenerate`);
    return ghost;
  }
  ```
  `referenceAspect` comes from the reference still's measured size (`expo-image` `onLoad`, the way `PhaseBlock`'s `Still` measures it). Load the reference still for the phase invisibly (`style={{ width: 1, height: 1, opacity: 0 }}`) to measure it once per skill. `athleteAspect` comes from the video's `videoTrack.size` in video mode, or the still's `onLoad` in flipbook mode.
- **`VideoReplay`:** `const player = useVideoPlayer(replay.videoUri, (p) => { p.muted = true; p.timeUpdateEventInterval = 0.05; p.play(); })`. Subscribe with `player.addListener('timeUpdate', ({ currentTime }) => { const step = playbackStep(currentTime * 1000, replay.phaseSeekMs[focusPhase]); player.playbackRate = step.rate; if (step.freeze) { player.pause(); player.currentTime = replay.phaseSeekMs[focusPhase] / 1000; onFrozen(); } })`. On chip press: `player.pause(); player.currentTime = replay.phaseSeekMs[phase] / 1000;` then set frozen. A "Replay" text button (`accessibilityRole="button"`) resets `currentTime = 0`, sets `playbackRate = 1`, clears frozen, and calls `play()`. `<VideoView contentFit="contain" nativeControls={false} />` inside a box with `onLayout`. When frozen and the ghost is non-null, draw `<GhostSkeleton rect={containRect(box, athleteAspect)} ... />` over it. On a `statusChange` event with `status === 'error'`, `console.error('[ReplayHero] video failed for', attemptId, error)` and switch to flipbook.
- **`FlipbookReplay`:** an `expo-image` of `stillUrls[selectedPhase]` with `contentFit="contain"` and the same box/`GhostSkeleton` overlay. Always "frozen".
- **`PhaseChips`:** a horizontal row with one `Pressable` per phase, `accessibilityRole="button"`, `accessibilityState={{ selected }}`, label `skillLabel(phase)`, and background from `severityStyle` (`app/lib/severityStyle.ts`) for `feedback[phase]?.severity`. Pending (no feedback yet) uses `colors.panel`. Minimum height `layout.minTouchTarget`.
- `severityColor` for `GhostSkeleton`: `colors.flag` for `major`, `colors.flagMinor` for `minor`, and no marker for `good` (pass `focusJoint={feedback[phase]?.priorityJoint ?? null}`, which is already null on clean phases).

- [ ] **Step 4:** `npm test --workspace app` should all pass.
- [ ] **Step 5: Checkpoint.** `feat(app): ReplayHero - your clip freezes at the focus phase with the reference ghost over you`.

---

### Task 7: Restructure the results card (≤ 20 words first screen)

**Files:**
- Modify: `app/components/AttemptComparisonCard.tsx`, `app/components/NextRepCard.tsx`, `app/components/PhaseBlock.tsx`
- Test: `app/components/results.test.tsx`, `app/components/PhaseBlock.test.tsx`

**Interfaces:**
- Consumes: `ReplayHero` (Task 6), `phaseCue` (Task 3).
- `NextRepCard` props: drop `headline` and `metric`. It keeps `focus`, `focusTrend`, `drill`, `onRecordNext`.
- `PhaseBlock` gains `whyOpen` behaviour internally (local state, collapsed by default).

- [ ] **Step 1: Failing tests** in `results.test.tsx` (reuse its `attempt()` / `content` helpers):

```tsx
it('first screen stays within the 20-word budget', () => {
  const a = attemptWithCoaching(); // extend attempt() with a coachOutput whose focus phase has cue 'Drive the elbow up before contact'
  render(<AttemptComparisonCard attempt={a} skillContent={content} size="featured" onRecordNext={() => {}} />);
  const firstScreen = screen.getByTestId('first-screen');
  const words = (firstScreen.textContent ?? '').trim().split(/\s+/).filter(Boolean);
  expect(words.length).toBeLessThanOrEqual(20);
});

it('the breakdown is collapsed by default and opens on tap', () => {
  render(<AttemptComparisonCard attempt={attemptWithCoaching()} skillContent={content} size="featured" />);
  expect(screen.queryByText('WHAT HAPPENED')).toBeNull();
  expect(screen.queryByText("Coach's take")).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: /see full breakdown/i }));
  expect(screen.getByText("Coach's take")).toBeTruthy();
});
```

In `PhaseBlock.test.tsx`: the beats and metric rows are hidden until the "Why?" button is pressed. The phase shows its `phaseCue` line by default.

Before writing these, read the existing tests in both files. Any test that asserts beats or metric rows are visible by default must be updated to press "Why?" first. That is an intended behaviour change, not a regression.

- [ ] **Step 2:** `npm test --workspace app -- results PhaseBlock` should FAIL.

- [ ] **Step 3: Implement**
  - `AttemptComparisonCard`: render order becomes header → `<View testID="first-screen">` containing `<ReplayHero .../>` + `<NextRepCard .../>` → a `Pressable` "See full breakdown" / "Hide breakdown" (`accessibilityRole="button"`, local `useState(false)`) → when open: `PhaseStrip`, "Coach's take" (`overallFeedback`), the `PhaseBlock` grid, the pending row, and "Since last session" (`progressNote`). Move the `attemptFrames` / `referenceFrames` state it already fetches down into `ReplayHero` as props, so there is no second fetch.
  - The cue text is rendered only in `ReplayHero`, not repeated in `NextRepCard`, because the word budget counts both. `NextRepCard` keeps the eyebrow ("Your next rep" / "Clean rep - your next level"), trend line, drill name and button. Remove the `headline`, `tags` and `cue` blocks, and remove the `metric` prop and the `sideLabel` / `metric.label` tags.
  - If the eyebrow + trend + drill + button + cue exceeds 20 words for the longest drill name in `content/skills/*.json`, move the drill line into the breakdown. Measure it with the test, don't guess.
  - `PhaseBlock`: under the stills, show `phaseCue(feedback)` (`type.body`, weight 600). Then add a `Pressable` "Why?" (`accessibilityRole="button"`, `useState(false)`) that reveals the existing `Beat`s and metric rows. Leave the pending / unmeasured rows unchanged (always visible), because they are status, not coaching.

- [ ] **Step 4:** `npm test --workspace app` should all pass. `npm test --workspace pipeline` should all pass.
- [ ] **Step 5: Checkpoint.** `feat(app): results lead with the replay and one cue; breakdown on tap`.

---

### Task 8: End-to-end verification and docs

- [ ] **Step 1: Web smoke test.** Run `npm run web --workspace app` and open a completed attempt from history. Its video is not on this device, so the flipbook mode should appear. Check that:
  - the chips switch phases,
  - the ghost sits on the body, not the letterbox bars,
  - the first screen shows ≤ 20 words.
  Screenshot each phase.
- [ ] **Step 2: Device test** (EAS development build, per the Stack facts in `CLAUDE.md`). Record a real tennis forehand. On results, the clip should autoplay muted, slow near the focus phase and freeze there, with the ghost drawn over it and the two focus dots joined. Check that:
  - "Replay" works,
  - chips jump to each phase,
  - a relaunch still replays (the replay index persisted).
  Screenshot the freeze frame. **Be picky about pixel alignment**: the ghost's hips must sit on the athlete's hips. If they don't, suspect aspect handling first (video `videoTrack.size` vs rotated portrait metadata).
- [ ] **Step 3: Left-hander check.** Use an attempt whose side differs from the reference's (for example a mirrored clip). The ghost's hitting arm must be on the athlete's hitting side.
- [ ] **Step 4:** Update `README.md` (results page section), `docs/ARCHITECTURE.md` if it describes the results card, `STATE.md` ("Works today" with the command and observed output), and prepend a `SESSION-NOTES.md` entry. Also add a decision record `docs/decisions/0020-ghost-skeleton-results.md` covering why a ghost over your own clip was chosen over side-by-side reference video (egress, camera mismatch, history attempts).
- [ ] **Step 5: Gates.** `npm test --workspace pipeline`, `npm test --workspace coach`, `npm test --workspace app`, and `npm run check-state --workspace scripts` must all pass.
- [ ] **Step 6: Checkpoint.** Travis commits and deploys. The coach change reaches production only through `npm run deploy-hosted --workspace scripts`. Afterwards check `npm run usage-report --workspace scripts`, where egress should be unchanged.

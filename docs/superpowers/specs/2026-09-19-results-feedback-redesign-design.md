# Results feedback redesign: show, don't tell

**Date:** 2026-09-19
**Status:** Design approved by Travis 2026-09-19 (decisions below)
**Problem:** the results page is too wordy. An attempt renders about 15 text blocks: a next-rep card,
then four phases, each with a headline, up to three labelled coaching beats (WHAT HAPPENED / WHY IT
MATTERS / WHAT TO FEEL, or KEEP DOING / WORK ON NEXT) and metric rows. The athlete has to read
paragraphs to learn something their eyes could see in one second.

## Page priority (decided)

The page has two jobs, in this order:

1. **Between reps (primary):** "what do I change on the next swing?" Answerable in about 5 seconds,
   with one visual and one short cue.
2. **After the session (secondary):** "help me understand my form." Available on tap, never
   expanded by default.

## What the app already has, and what it costs to show

| Asset | Where it lives | Cost to show |
|---|---|---|
| Athlete's video | On the phone (`persistRecordingLocally`), **just-recorded attempt only**. History rows have no attempt-to-file link | Free, local |
| Athlete's key-frame stills and landmarks | `rendered-frames` bucket / already fetched | Already paid |
| Reference key-frame stills and landmarks | Already fetched for the reference ring | Already paid |
| Reference video | Storage, but no longer returned by the API (`ReferenceMedia` has stills only) | New egress on every view. The free plan's egress was exceeded once already (`docs/DEPLOYMENT.md` § Cost and growth) |
| Reference full landmark track | `pose_extractions.landmarks` | New egress, and guarded by `egressGuards.test.ts` |

## Approaches considered

**A. Text diet only.** Add a ≤8-word `cue` per phase to the coach schema, show only the cue by
default, and collapse everything else. Cheap, and it fixes wordiness, but adds no visual
explanation.

**B. Synced side-by-side video.** The athlete's clip (local) and the reference clip (streamed) are
time-warped so the phases line up and pause at the focus phase. The most "video" option. Costs:
per-view egress for the reference clip (mitigated by caching one clip per skill on the device), no
video for history attempts, and two different camera angles and body sizes side by side, which
is the same "two small figures that don't compare" problem the framed stills just solved.

**C. Ghost-skeleton replay (recommended).** Play the athlete's **own** clip. At each phase key
frame it slows and freezes, and the **reference skeleton is drawn over the athlete's body**,
scaled and anchored to their torso. The flagged joint shows two dots (yours in the severity color,
the target in accent) with an arrow between them, plus one cue line. The gap between the two
skeletons *is* the feedback, so no paragraph is needed.
Zero new egress, since it uses only the key-frame landmarks already fetched. It is the most direct
comparison possible: the same body, the same camera, one picture.

**Recommendation: C, with A's text diet shipped first.** A fixes wordiness on its own and is also
the caption layer C needs. B stays a later option (see Out of scope).

## Design

### 1. Page structure (top to bottom)

1. **Replay hero.** The athlete's clip, autoplaying once muted. It runs at normal speed, slows to
   0.25x approaching the **focus phase** (`lib/progress.ts` `nextFocus`), freezes, and fades in
   the ghost skeleton with the focus cue. Phase chips under the video (`Setup · Load · Contact ·
   Finish`) jump to any phase's freeze frame. Chip color = phase severity.
2. **One cue + drill + "Record your next rep".** This is today's `NextRepCard`, cut down to the eyebrow,
   the cue, the trend line and the button. The headline goes (the hero shows it).
3. **"See full breakdown"** (collapsed). Today's `PhaseBlock`s, each trimmed to still pair + cue,
   with the long beats and metric rows behind a per-phase "Why?" disclosure. Metric numbers appear
   nowhere else on the athlete-facing page. "Coach's take" (`overallFeedback`) and "Since last
   session" (`progressNote`) also move inside the breakdown.

Word budget on first screen: **≤ 20 words** (cue ≤ 8, trend ≤ 6, button 4).

### 2. Ghost skeleton geometry (pure, `pipeline/`)

A new pure function `ghostPose(athleteKeyFrame, referenceKeyFrame, side)` returns the reference
landmarks mapped into the athlete's image space:

- **Anchor:** mid-hip. **Scale:** torso length (mid-shoulder to mid-hip), which holds up under
  camera distance changes better than full height (feet are often cropped or occluded).
- **Laterality:** mirror the reference when `referenceSide !== side` (ADR 0003's model), so a
  left-hander sees a left-handed target.
- **No rotation fitting.** A difference in torso lean between athlete and reference is often the
  flaw itself, so it must stay visible, not be warped away. `ghostPose` returns `null` only when a
  torso landmark is missing or the torso is degenerate (shorter than `MIN_TORSO_HEIGHTS`).

The app draws the ghost live over the video with absolutely positioned React Native views (one
rotated bar per `POSE_CONNECTIONS` edge). The edge list comes from `pipeline`, so no renderer invents
its own topology. Views are used instead of `react-native-svg` because a new native module means a new
EAS build, and views also work on `expo start --web`.

### 3. Coach output changes

- Add a per-phase `cue: string | null` (**≤ 8 words**, imperative, body-felt: "Drive the elbow
  up before contact"). It is declared nullable because a clean phase with no `workOnNext` has nothing
  to cue. The prompt asks for the budget. `parseResult` enforces it: an over-budget cue is
  `console.warn`ed and stored as `null`, and the whole response is not rejected. This matches how a
  missing `correction` is already handled, because degrading good coaching to fallback text over one
  long line is worse for the athlete. `fallbackCoaching` writes `cue: null`.
- Keep `observation` / `whyItMatters` / `correction` for the breakdown. They move behind "Why?".
- Old rows without `cue` show the first sentence of `correction ?? workOnNext`, following the
  existing `observation === undefined` discriminator pattern.

### 4. Local video for the replay

- Persist an `attemptId → local video uri` map when the attempt is submitted (Documents, same
  best-effort pattern as `skillPreference.ts`).
- **Fallback, always available:** when the file is missing (history attempt, reinstall, web), the hero
  becomes a **still flipbook**: the four framed key-frame stills with the ghost skeleton drawn
  on each, and the same chips and freeze-on-focus. This uses the same geometry with no video.

### 5. Error handling

- `ghostPose` returns `null` (angle mismatch, missing landmarks). The hero shows the athlete's still
  with the existing reference ring pair instead. Log the reason, never blank.
- Video fails to load: fall back to the flipbook and `console.error` with the attempt id.
- No coaching yet: the hero plays without a cue, and the chips show pending.

### 6. Testing

- `pipeline`: `ghostPose` on a **real-clip fixture** (`real-clip-tennis-forehand-dimitrov-rep1.json`
  vs the tennis reference). Assert the ghost's mid-hip lands on the athlete's mid-hip, its torso
  length matches within 5%, the mirror flips on opposite sides, and it returns `null` on a large
  torso-angle mismatch.
- `coach`: `cue` word budget: kept when ≤ 8 words, nulled with a warning when over, and forced to null on fallback.
- `app`: the hero picks video vs flipbook correctly. The first screen renders ≤ 20 words (a
  text-count assertion on `results.test.tsx`). The breakdown is collapsed by default.
- End to end on a real phone clip, screenshot-reviewed for pixel alignment of the ghost on the body.

## Out of scope (later, if C proves out)

- Synced reference **video** (approach B), with one cached download per skill per device.
- Audio cue ("elbow up") read aloud during the freeze.
- History attempts replaying video (needs video sync across devices, which ADR 0014 rules out).

## Decisions (Travis, 2026-09-19)

1. **Between reps first.** One visual and one cue on the first screen. The breakdown is collapsed.
2. **Ghost skeleton (C)**, not side-by-side reference video. B stays out of scope.
3. **Metric rows move inside the breakdown's per-phase "Why?"** and stay visible there, not only in
   devtools.

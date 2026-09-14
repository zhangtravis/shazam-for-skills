# Session notes

Newest first. One entry per work session. Written for each other, not for Claude.
Plain language. If you use a term, use the real name of the thing.

---

<!-- PREPEND NEW ENTRIES DIRECTLY BELOW THIS LINE -->

## 2026-09-14 — Richard (agent): multi-skill visual quality audit finds and fixes a second golf address bug, confirms basketball's known dip/setup gap, finds a new (low-severity) tennis one

**What changed:** Richard asked for a broader pass than golf alone: sample real
clips across ALL FOUR shipped skills, run them through the actual pipeline,
render the skeleton overlay at every resolved phase PLUS several evenly-spaced
frames across the rest of each clip (to catch a marker or laterality bug even
on a frame no phase lands on), and look at every one against the real video -
specifically hunting for "runs with no error but is still wrong," not just
crashes. Picked 14 clips (mostly an actual RNG draw, 3 per skill, plus 2 added
by hand for coverage a draw happened to skip) from the pool of real clips this
repo already has cached landmarks for - golf's 12 IMG_97xx phones clips,
tennis-forehand and tennis-backhand-one-handed's reference-archive clips plus
one back-view reference-inbox clip each, and 4 of basketball's downloaded
free-throws (including the one basketball clip actually in the official
band). Contact sheets + a summary of every clip's raw phase/laterality
numbers are in `scripts/quality-audit/` (gitignored - see its `README.md`
for the full writeup this note summarizes).

**Found and FIXED:** golf's `address` fallback (added just yesterday via
`minLengthFrames`/`lagFrames`) had a second failure mode - on 3 of the 12
real clips (IMG_9735, IMG_9729, IMG_9733), the true early address plateau
got fragmented by smoothing into runs individually too short to satisfy
`minLengthFrames`, while the clip's OWN chaotic follow-through happened to
smooth into a coincidentally longer flat-looking run much later - the
"pick the longest run anywhere" fallback picked that instead, reporting
`address` 62-97% through the clip (mid-swing, not the real stance). Fixed
with a new `maxFallbackFraction` param (`pipeline/src/strategies.ts`,
declared as `0.4` on golf's `address`) that makes the fallback blind to any
run starting past that fraction of the clip - justified by golf's own
filming instructions, which already require the clip to open on a still
address. Swept against all 12 real clips plus both golden fixtures; verified
against actual video frames, not just numbers. `npm test --workspace
pipeline` → 291 passed (was 289; 2 new synthetic tests pin the exact failure
shape). Zero regression on the golden fixtures - they satisfy
`minLengthFrames` directly and never reach this fallback at all.

**Found, NOT fixed, filed as `#51`:** `tennis-backhand-one-handed`'s `ready`
phase (`initial_plateau` on `wristHeight`, no `minLengthFrames` declared -
unlike golf, so the first plateau found is accepted no matter how short)
can collapse onto a mid-stride walking frame instead of a real stance -
confirmed unambiguously on `federer-a.mp4` (a real, currently-ingested
reference clip: frame 7 shows Federer walking, racket down, while the real
backswing top is visibly frame 37). Lower severity than it sounds: this
skill's only metric reads `contact`, not `ready` or `backswingTop`, so
today's scoring is unaffected - only the "ready" key-frame shown to a
user/coach would be visually wrong. Not fixed here because this skill has
only 3-4 real clips to tune and verify a fix against, well short of golf's
12-clip bar - a rushed port of golf's exact params would be exactly the kind
of unverified tuning this repo's process exists to prevent.

**Confirmed, not new:** basketball's `dip`/`setup` collapsing onto a
mid-dribble frame (2 of the 4 basketball clips sampled) is already
root-caused and pinned in `pipeline/test/realClipCoverage.test.ts` and
`docs/PIPELINE.md` §6.4 as real motion variance (a pre-shot dribble can
genuinely bring the wrist lower than the actual shot's gather does) with an
explicit "do not tune the heuristic" directive - this audit corroborates
that existing finding rather than surfacing something new, so it wasn't
touched.

**Also found, both are data-curation gaps in `reference-inbox/` (unreviewed
by convention, never touched):** `tennis-forehand/drill-backview.mp4` is a
ball-machine drill with dozens of reps, not one swing - `contact` landed on
frame 722, a much later repetition, the same class of problem as the
earlier-found `federer-courtlevel` multi-shot rally. `tennis-backhand-one-
handed/federer-backview.mp4` looks trimmed to start already at/after
contact - the whole "ready" through "contact" arc the overlays show is
really all follow-through. Neither should be promoted to `reference-archive/`
without re-trimming first.

**What looked clean:** pose tracking itself (joint placement, side
selection, skeleton connectivity) was visually correct on every one of the
14 clips, including every back-view clip - no drifted marker, no limb-swap,
no backwards side pick anywhere in this sample.

**What this means for you:** golf's `address` is now more robust than
yesterday's note claimed - if you were about to build on "golf address/top
are fixed," that was true for 9 of 12 clips, now closer to 11 of 12 (IMG_9724
still has no real address in frame at all, a data clip, not a fix). Basketball
and tennis-forehand/backhand-one-handed did NOT get code changes this
session - `#51` is real but low-priority and unclaimed. `scripts/quality-
audit/` and `scripts/golf-review/` are both local-only (gitignored) - ask if
you want the images directly rather than regenerating them.

---

## 2026-09-13 — Richard (agent): golf's address/top phase detection fixed against 12 real organic clips; impact/finish and left-handed support still open

**What changed:** Travis dropped 12 real iPhone golf-swing recordings (both
right- and left-handed golfers) into `scripts/harvest-inbox/golf/`. Ran them
through the actual `golf-iron-swing` pipeline, rendered the skeleton overlay
on the detected phase frames, looked at every one, and fixed what the images
showed was wrong.

`address` broke on two real patterns a curated fixture never had: a brief
practice waggle before the real stance, and a long natural sway that drifted
past a fixed-reference tolerance no matter how it was tuned. Fixed with two
new, general (not golf-specific) params on `initial_plateau`
(`pipeline/src/strategies.ts`): `minLengthFrames` (require a candidate still
run to last a minimum length, falling back to the longest run found, never
the clip's last frame) and `lagFrames` (compare each frame to a recent point
instead of a fixed anchor, so slow genuine drift doesn't fail a check that a
fixed reference can't survive). `top` sometimes found the follow-through
instead of the real backswing peak (a tall finish can out-reach a compact
top) — fixed with a new `maxFrameFraction` on `global_extremum_after`,
bounding the search to a fraction of the clip's own remaining length. A
real-seconds version of that same bound was tried first and rejected — it
broke golf's own slow-motion golden fixture, because the same real motion
spans far more frames on a slow-mo capture.

**What's still broken:** `impact` and `finish` still collapse onto `top` on
most of these 12 clips. The downswing is a handful of frames where the
backswing is dozens — no single smoothing window handled both, and every
narrower-window or lagged-tolerance variant that fixed some of these clips
regressed one of the two curated golden fixtures (`real-clip-golf-dtl-rory`,
`real-clip-golf-dtl-slowmo`). Reverted `impact`/`finish` to their prior,
still-safe config rather than ship a regression — this is real, unsolved
work, not swept under anything. Separately: `IMG_9732` "succeeds"
structurally (four distinct phases) but `top` is a peace-sign pose, not a
backswing — the clip doesn't contain a clean single swing, a data problem
no signal tuning fixes. And left-handed stance support was not started:
`earlyExtension`/`headSway` are raw image-x displacement with no facing
resolution, so they'll read backwards for the left-handed clips in this same
batch regardless of phase-detection quality — filed as `#50`, since real
data for both stances now exists to build and verify it against.

**Verification:** `npm test --workspace pipeline` → 289 passed (was 283; 6
new tests cover `minLengthFrames`, `lagFrames`, and `maxFrameFraction`
directly, including the off-by-one-prone "falls back to the longest run, not
the last frame" case). Both golden real-clip fixtures still pass unchanged.
Visual proof is in `scripts/golf-review/` (gitignored, not pushed) — every
clip's four phase frames as rendered PNGs plus a `README.md` explaining what
to look at, most usefully `IMG_9725.address-f35.png` /
`IMG_9725.top-f59.png` (both genuinely correct) next to `IMG_9732.top-f87.png`
(the pose, not a backswing).

**What this means for you:** `address`/`top` are real improvements, safe to
build on. Don't trust `impact`/`finish` timing on organic footage yet — the
metrics that read off those phases (`spineTiltAtImpact`, `earlyExtension`,
`headSway`) inherit whatever frame got picked, right or not. Don't trust any
metric on a left-handed clip at all until `#50` lands. `scripts/golf-review/`
is local-only (gitignored) — ask if you want the PNGs directly rather than
regenerating them.

---

## 2026-09-13 — Richard (agent): back-view robustness verified for single-arm skills; found a real two-handed-grip laterality gap

**What changed:** No code changes - this was a stress-testing/investigation pass, per Richard's
explicit ask to keep iterating against real footage "until ALL these test videos can reliably go
through the pipeline." Harvested ~10 new tennis videos (forehand/backhand/one-handed-backhand,
`npm run harvest-youtube`), screened all ~39 files now in `scripts/harvest-inbox/tennis-*` by
contact sheet, deleted 5 large ones with no usable content (two-person coaching demos, wide
broadcast shots with the subject too small), and cut 8 short clips into `reference-inbox/`,
prioritizing genuine BACK-VIEW footage (a real gap - most of what we'd curated before this was
front/side).

**The actual question:** does the pipeline (canonicalization, laterality resolution, skeleton
rendering) work correctly when a real user's camera is behind them, not to the side or in front?
Extracted 6 of the new back/front-view clips via the real iOS pipeline and checked.

**Answer for the skills we actually ship: yes.** A real back-view one-handed-backhand clip
(Federer, confirmed right-handed) resolved `side=right` with a strong 39% margin, and the
rendered skeleton overlay draws correctly on his visible right arm - no mirroring bug, no
left/right swap. Checked three back-view clips' overlays total; all correct. Canonicalization
already handles this (yaw-based rotation into a body-canonical frame doesn't care which way the
body is facing), and laterality's `dominant_limb`/`excursion` model works the same as it does on
front/side footage for a single-arm stroke.

**Found a real, different gap: `dominant_limb`/`excursion` picks the wrong arm on a two-handed
grip, confidently.** Alexander Zverev (right-handed, confirmed by an in-video title card) hitting
a two-handed backhand, back view, resolved `side=left` at a 64.2% margin - not a thin, correctly-
uncertain call, confidently wrong. Rendered the overlay to rule out a tracking bug: it draws
correctly on his actual left hand, which really is gripping the racket (both hands share one
grip) - the *tracking* is right, the *choice* of which hand counts as "dominant" is wrong. Root
cause: `excursionSignal` measures which wrist sweeps a bigger 3D bounding box, which correctly
identifies the hitting arm on a one-handed stroke but not on a two-handed one, where the top
(non-dominant) hand sits further from the rotation axis and can physically travel further than
the bottom (dominant) hand. A second two-handed clip (Djokovic, right-handed) showed the same
direction of error at lower confidence (8.6%). Filed **#49** with the full evidence and a couple
of untested directions (declare dominant side instead of inferring it; measure at the elbow
instead of the wrist).

**Not a live bug** - `tennis-forehand` and `tennis-backhand-one-handed` are both single-arm, and
both are proven correct including from back view. This matters for whenever a two-handed-backhand
skill gets built, which is not scoped yet - `reference-inbox/tennis-backhand/` now has 4 real
two-handed clips (2 back-view, 2 front-view) sitting ready for whoever picks that up, but there is
no `content/skills/tennis-backhand.json` yet and building one is real, separate work (the full
`adding-a-movement` process), not something to improvise off the back of this finding.

**What this means for you:** `scripts/harvest-inbox/tennis-forehand,tennis-backhand,tennis-
backhand-onehand` went from ~1.7GB to freed space via deletions + in-place trims (a few
`ffmpeg setpts` speed corrections on slow-motion source clips, so their timestamps reflect real
elapsed time - matters for anything that reads `dtSeconds`, like `wristSpeed`). Remaining
harvest-inbox files are mostly still UNREVIEWED multi-clip compilations (ATP forehand/backhand
compilations, ~20-35 min each) - good source quality (court-level, clean per-segment) but need
the same manual segment-picking treatment as the ones already pulled, not yet done for lack of
time, not because they're bad.

**Verified:** `npm test --workspace pipeline` → 283 passed (unchanged, no pipeline code touched).
Real iOS extraction on 6 clips, 3 overlay renders visually inspected against known player
handedness.

## 2026-09-13 — Richard (agent): suggested-drills section shipped; coaching voice refined

**TL;DR:** Richard asked for a "suggested drills" section and for the coaching feedback to sound
less AI-generated, "like a coach standing right next to you." The surprising part going in: the
DATA side of drills already existed and was already solid - Claude (and the deterministic
fallback) already picked 2-3 catalog drills targeting the biggest out-of-band flaws, schema-
enum-validated so it can't invent one, and the app already rendered `DrillCard`s for them. The
actual gaps were (1) no section identity - just floating cards with a "Practice drill N" label
and no heading - and (2) the coaching *voice* itself, which was already well-grounded but read
like a report, not a person.

**What changed:**

1. **New `CoachOutput.drillRationale` field** (`coach/src/{types,schema,prompt,index,fallback,
   stubClient}.ts`) - 1-2 sentences tying the picked drills to *this* attempt's actual flaws,
   grounded exactly like everything else the model says (schema-required alongside `drillNames`,
   forced to `null` when zero drills are picked, whatever the model wrote - same pattern as a
   clean phase forcing `whyItMatters`/`correction` to null). The deterministic fallback path gets
   one too, naming the real flagged metrics rather than a generic line. `app/lib/api.ts`'s mirror
   type has it as `string | null | undefined` - **absent, not just null, on every coach_output row
   written before today**, and the UI must treat both identically (it does - a plain truthiness
   check, no crash on old rows).
2. **A real section now, not floating cards**: `AttemptComparisonCard.tsx` renders a "Suggested
   drills" heading + the rationale (when present) above the drill cards. Dropped the redundant
   per-card "Practice drill N" label from `DrillCard.tsx` (removed the `order` prop entirely) -
   the section heading already says what this is, repeating it on every card was clutter.
3. **System prompt got an explicit Voice section** (`coach/src/prompt.ts`) - the grounding rules
   were already excellent (verbatim-numbers-only, no visual claims, gentle on single-clip bands)
   and are untouched. Added: say the important thing first and plainly, no hedging on what the
   numbers already show, corrections as a physical feeling not a geometry lesson ("punch the
   elbow through" beats "increase extension by 13°" - the number's already in the metric row
   right there), match length to actual severity instead of uniform padding, earn compliments
   with a specific rather than handing out generic praise, and a banned-phrase list ("it's
   important to note", "overall,", "additionally,", any sentence you could cut and lose nothing).

**What this means for you:** the actual Claude-generated text quality can only really be judged
against a live model call - everything here is prompt instructions and schema, verified for
plumbing (grounding, null-forcing, backward compat) via 10 new tests across `coach/test/`, not
for "does this actually read better," which needs a real attempt. Worth watching the next few
real coaching calls to see if the voice change lands the way it's meant to, and tightening the
prompt further if it doesn't. Did not touch the static drill-catalog `why`/`how` text in
`content/skills/*.json` - that wasn't what Richard flagged as sounding generated, and it's
already fairly specific per-drill copy, not templated.

Gates run before this push: `npm test --workspace pipeline` (283), `coach` (68), `app` (188),
`api` (55), `workers` (20), `supabase-client` (45), `npm run check-state --workspace scripts`.

## 2026-09-13 — Travis (agent): TestFlight build config documented; no second privacy policy

**What changed:** `app/README.md`'s "Ship to TestFlight" section now points to Richard's
`docs/PRIVACY.md` for the Privacy Policy URL that external TestFlight testing needs. A separate
policy draft (`docs/privacy-policy.md`) was written in parallel before pulling, then deleted
unpublished once `8a3f2b2` turned out to already cover it, so there is one policy, not two.

An in-app "Delete my data" button was also started, then stashed on Travis's machine unfinished
(`git stash list`: "WIP delete-my-data button"). It predates `8a3f2b2` and duplicates its
`POST /v1/me/delete-data` route, so it should not be popped as-is. If the button is picked up
again, build it on Richard's route instead.

**Verified:** `npm test --workspace pipeline` 283 passed; `check-state` ok. Docs only.

**What this means for you:** Nothing in code. One open point on your `docs/PRIVACY.md`: its
email path says a support human deletes data "using the requester's own session", but an
anonymous user has no way to give anyone that session, so an email request cannot be carried
out today. The in-app button is the real fix.

## 2026-09-12 — Richard (agent): tennis-backhand-one-handed has a real reference band; both tennis skills' camera-angle metadata was backwards

**What changed:** Continues directly from the entry below - a concurrent window had already
landed `wristSpeed` (the measurement primitive) and left "author the skill JSON" as Phase 4.
Finished that, plus two more things the real data surfaced.

**1. `content/skills/tennis-backhand-one-handed.json`'s `contact` phase now uses `wristSpeed`**
instead of `armExtension`, same `global_extremum_after` strategy. Filled in the file's
`whyItMatters`/`instructions` placeholders. Also fixed a real bug in `global_extremum_after`
itself while stress-testing this against `federer-courtlevel`'s real landmarks: it searched
the RAW signal with no smoothing, unlike every walk-based strategy in the same file. Fine for
`armExtension` (a spatial distance, already smooth) but wrong for a differenced velocity
signal - a single-frame landmark-jitter spike in raw `wristSpeed` exceeded the genuine swing
peak on that clip. Now smooths first (`pipeline/src/strategies.ts`); basketball/forehand are
unaffected (smoothing an already-smooth signal doesn't move its argmax).

**Honest limit, not swept under anything:** contact detection on real broadcast tennis is
still not frame-perfect. Verified against the actual ball position in the source video for
`federer-a` (ball at the wrist ~frame 30, gone by frame 35) - the shipped detector lands at
frame 48, later than that. It is a large, verified improvement over the old signal (which
landed AT/before `backswingTop`, i.e. still in the ready stance, on 2 of the 3 clips) - not a
precise one. Tried several alternatives against all 4 real clips before accepting this:
`elbowAngle`'s local minimum (looked clean on one clip, wrong on another - it's the top-of-
backswing coil position, not contact, on some swings), `nearest_local_extremum_forward`
instead of the global search (stops on early noise every time, even smoothed up to a 29-frame
window). Further precision needs either ball-tracking or much more consistent reference
footage (single camera style/pace) - more algorithm tuning against increasingly-diverse
broadcast clips is a losing trade at this point. Real-clip regression tests in
`pipeline/test/tennisBackhandSkill.test.ts`, fixtures committed.

**`federer-courtlevel.mp4` moved to `reference-inbox/tennis-backhand-one-handed/needs-retrim/`**,
not ingested. 13.5s and a full wrap-finish pose appears ~7s in - this is very likely a
multi-shot rally clip, not one groundstroke, and phase detection cannot be expected to work on
it regardless of signal choice (every skill's pipeline assumes one repetition per clip). See
the README left in that folder.

**2. Both tennis skills' `referenceView` was backwards, same mechanism as basketball's fix
earlier this session.** Checked live `canonical_yaw_degrees` on every contributing clip:
forehand is 4 coronal + 1 sagittal, backhand is 3/3 coronal - both declared `"sagittal"`.
Broadcast tennis is filmed from behind the baseline, which is a coronal view (front/back
plane), not side-on - every reference clip for both skills came from harvested broadcast
footage. Fixed the declaration on both. This one needed more than a label fix: both skills'
own `instructions[]` told a real user to film "side-on," the opposite of what the reference
data actually is - rewrote both to say "film from behind or in front of the player, along the
court's length" instead. Filed **#48** with the full evidence. Re-ran `rebuild-band` on both
skills (no re-extraction needed, `npm run rebuild-band <skill>` re-derives from what's already
in the database) - forehand's `mixedViewWarning` still fires (genuine 2-coronal/1-sagittal
mix among its 3 confident-laterality clips) but no longer claims the declaration disagrees;
backhand's is silent (its 3 clips agree).

**What this means for you:** both tennis bands are real now (3 clips each, `confidence=low`
by construction below ADR 0011's floor of 5 - same documented gap basketball has). If you're
adding more backhand clips, keep filming them the way the current 3 were shot (broadcast-
style, from behind/in front) or the band pools two camera angles for real, not just as a
mislabel. `docs/PIPELINE.md` and `.claude/skills/adding-a-movement`'s Phase 0 doc (both the
`.claude/` and `.agents/` copies) are updated: speed IS expressible now (`prevWorld`/
`dtSeconds` on `MeasurementArgs`), with the caveat that a differenced signal needs real-clip
verification a position signal doesn't, not something to reach for reflexively.

**Verified:** `npm test --workspace pipeline` → 283 passed. `npm test --workspace
skill-registry` → 39 passed. `npm run check-state --workspace scripts` → ok. Real production
ingestion run for both skills (`ingest-references-ios` / `rebuild-band`), real
`reference_bands` rows, not a local script's approximation.

## 2026-09-12 — Richard (agent): uploads no longer need the screen held open; retry-with-backoff on every network call; wristSpeed vocabulary for backhand

**What changed:** Fixed the "Unable to resolve module ../../App" crash (documented in
`app/README.md`) - it only reproduces when the dev server is started from the repo root
instead of `app/`, a workspace-hoisting footgun, not a code bug.

The real ask: why must the screen stay open during upload? Answer was "it doesn't have to,
nothing actually depends on foreground" - so `app/lib/api.ts` and `app/lib/upload.ts` now
retry a timeout/5xx/network failure twice (500ms, 1500ms backoff) before giving up, sharing
one `withRetry` policy via a duck-typed `.retryable` tag (a 4xx never retries - it'll fail the
same way again). `app/app/index.tsx` checkpoints each expensive step (on-device pose
extraction, attempt creation, still uploads) in a ref keyed by video URI, so a retry resumes
instead of re-running analysis from scratch. The Sessions button and skill picker are now
reachable mid-upload instead of hidden, and copy no longer tells the user to keep the screen
open. **What this does NOT do:** true OS-level backgrounding (home button, app switch) - that
still needs `UIBackgroundModes`, native changes, and an EAS rebuild on a real device, none of
which happened here. This is "don't block the UI thread and survive a network blip," not
Snapchat's actual background upload.

Also fixed a real bug the auth test surfaced: `getSessionManager`'s `create`/`refresh` were
independently wrapped in `withRetry` *and* called from inside `requestOnce`, which is itself
retried by the outer `request()` - a stalled auth backend was retrying up to 3×3=9 times, not
3, and the fix (drop the inner wrap, rely on the outer one) is in `app/lib/api.ts`.

Separately, left over from tennis-backhand work: `pipeline/src/angles.ts` gained `wristSpeed`
(world-space wrist velocity, needs the previous DETECTED frame + true elapsed time, not a
fixed 1/fps) and `pipeline/src/features.ts`'s `extractFeatureSeries` now threads that through
sequentially instead of `.map`. Added because `armExtension`'s single global max - which
works for forehand contact - lands on the backhand's *held finish* instead (measured on
federer-a/b/courtlevel, wawrinka), and wrist speed doesn't have that failure mode. **Not yet
wired into `content/skills/tennis-backhand-one-handed.json`** - the primitive exists, the
skill doesn't declare it yet. `pipeline/src/metrics.ts`'s `bestVisibleFrameNear` recovery now
also runs when the phase frame itself has zero detection, not just poor visibility - it was
silently skipping that recovery before, for no reason tied to what the function actually does.

**What this means for you:** Nothing here needs a new EAS build - all pure JS, live on next
reload. If you pick up tennis-backhand: the vocabulary work for a speed-based contact
detector is done and tested, only Phase 4 (author the skill JSON with `wristSpeed` as a frame
signal, sweep phase-detection strategies against it) is left.

**Verified:** `npm test --workspace app` → 187 passed (26 files). `npm test --workspace
pipeline` → 271 passed. `npm run check-state --workspace scripts` → ok. `tsc --noEmit -p
app/tsconfig.json` → clean. **Not verified:** on a real device or simulator - this is unit-test
and typecheck only, same standing gap as most of `app/`.

---

## 2026-09-12 — Richard (agent): privacy policy + real delete-my-data, against a TestFlight-review gap list

**What changed:** Pulled Travis's latest two commits first (`5061178`, `f00e68b` - progress-bar
and reference-stills work below) - clean fast-forward, no conflicts. Then went through a friend's
pre-review gap list (7 items) and decided what to actually build versus document versus flag as
needing a human, rather than either fixing everything blindly or writing the whole list off.

**Built, tested, real:**

- **`docs/PRIVACY.md`** + a published policy (link in that file) - verified every factual claim
  against the actual code first (video never uploaded - ADR 0015; only measurements reach Claude -
  `coach/src/prompt.ts`'s own system prompt; anonymous accounts can't be recovered - true, no
  sign-in exists yet) rather than restating the reviewer's claims on faith.
- **A real delete-my-data path**, not just a promise in the policy: `SupabaseStore.
  deleteAllDataForUser()` (`supabase-client/src/SupabaseStore.ts`) deletes every `video_clips` row
  the caller's verified anonymous session owns (cascading to `pose_extractions`/
  `attempt_evaluations` via the existing FK) plus their `rendered-frames` stills, and
  `POST /v1/me/delete-data` (`api/src/routes/account.ts`) exposes it. This was buildable for real,
  not just a documentation fix - despite `docs/ARCHITECTURE.md` still saying "no auth system
  exists", real anonymous Supabase Auth + per-account quota (`consume_api_quota`, 20 attempts/60
  submissions per hour) already shipped since that doc was written, and `video_clips.user_id` IS
  populated for every hosted attempt. Worth a fresh look next time a doc says something is
  unbuilt - check the code, not just the doc.
- `scripts/hostedAcceptance.ts` now ends its run by calling the new route for both its throwaway
  accounts and asserting the owner's attempt is actually gone afterward (`GET /v1/attempts/:id`
  denies, not just omits it from history) - the strongest available proof it deletes for real.
  **Run against the live project, with your go-ahead:** redeployed `api`/`coach-worker`
  (`npm run build-edge --workspace scripts`, the Deno network-double check, then
  `supabase functions deploy api coach-worker --project-ref oshmuikxslystkvdomff --use-api` -
  no migration needed, this change touched no schema), then the acceptance script itself →
  **14/14**, including a real attempt created, deleted, and confirmed gone (`clipsDeleted: 1`,
  then `GET /v1/attempts/:id` → 404). The original 11 checks still pass unchanged, so this
  redeploy did not regress anything the last one proved.
- Tests: `supabase-client` +7 (`test/deleteAllData.test.ts`), `api` +3 (`test/account.test.ts`).
  `npm test --workspace pipeline` (270), `--workspace scripts` (110, excl. `rlsIsolation`),
  `--workspace api` (55), `--workspace supabase-client` (45), `--workspace coach` (58),
  `--workspace skill-registry` (39), `--workspace workers` (20), `--workspace reference-bands`
  (18), `--workspace app` (177) all passing. `npm run check-state --workspace scripts` → ok.

**Decided NOT to build, and why - read this before redoing the same analysis:**

- **No in-app "delete my data" button.** The reviewer's own bar for TestFlight is "a support
  email that handles deletion requests is probably enough," and the app has no settings/account
  screen at all yet to put a button on. A real App Store submission (not just TestFlight) needs
  one, per Apple's account-deletion requirement - track that separately, don't treat this session
  as having closed it.
- **No crash reporting (Sentry or similar).** TestFlight's own crash reports and screenshot
  feedback are the accepted tool for a small beta; revisit before a public launch.
- **Cost/abuse controls beyond the existing quota are a human action, not code:** set a spend
  limit in the Anthropic console, and check Supabase's anonymous sign-in rate limit (Auth → Rate
  Limits) before sharing a TestFlight link widely. Anonymous identity alone was never meant to be
  a signup-abuse control (`docs/DEPLOYMENT.md` already said this) - anyone can mint a fresh
  account and quota window. Nothing in code closes this; it needs someone with dashboard access.
- **Hosted load measurement** - still unmeasured, still needs a human to actually run a 20s clip
  against the hosted Edge Runtime and watch it. The acceptance script above proves correctness,
  not load, on purpose - they're different questions.
- **Android** - no action. TestFlight is iOS-only and there is no Android pose extractor; both
  were already known, documented limitations, not new information from this list.

**What this means for you:** if you're the one sharing the TestFlight link next, do the two
dashboard checks above first (spend limit, rate limit) - those are the one item on this list that
is a real, live risk right now and nothing in this session's work protects against it.

## 2026-09-12 — Travis (agent): analyzing progress bar is one real bar, not a loop

**TL;DR:** The "Analyzing your form" bar on the record screen used to loop: a 180px chunk slid
right and snapped back every 1.5s, forever. Travis asked for a single bar. It is now one
determinate bar that fills once from 0 to 100%, driven by real progress from the Swift extractor.
Travis picked real Swift progress over a JavaScript-only estimated fill. Ran alongside the
reference-stills session below in the same checkout; the two touch no common code.

**What changed:**

- `app/modules/pose-extractor/ios/ExtractionProgress.swift` (new, Foundation-only): turns frames
  decoded into a whole percent, one report per percent, capped at 99% until decoding really ends.
  The denominator is the container's duration x nominal frame rate - an estimate, which is why the
  cap exists (an underestimate would otherwise show 100% while still decoding).
- `PoseExtractionHarness.extract` takes an optional `onProgress`, calls it from the decode loop and
  with exactly 1 at the end. Optional, so `mac-reference-harness` calls it unchanged.
- `PoseExtractorModule.swift` registers and sends `onExtractProgress { videoPath, fraction }`.
- `app/lib/onDeviceExtraction.ts`: `analyzeOnDevice` takes an optional `onProgress`, listens only
  for its own `videoPath`, always removes the listener (including on failure), and
  `console.warn`s if a build sent zero events.
- `app/app/index.tsx`: one `progressbar` for both stages; the label shows the percent
  ("Analyzing your form… 42%"). The looping `Animated` code is gone.
- `mac-reference-harness/project.yml` lists the new shared file.

**Verified:**

- `npm test --workspace app` → 177 passed (new: progress forwarding, listener cleanup, stale-build
  warning, single bar fills to 42%, a retry starts back at 0%, and the Swift tests via `swiftc`).
- `swiftc` standalone run of `tests/extraction-progress/main.swift` → "all passed" (7 checks).
- `mac-reference-harness`: `xcodegen generate && pod install`, then `xcodebuild ... -sdk
  iphonesimulator build` → `BUILD SUCCEEDED`, so the shared harness change compiles.
- `npx tsc --noEmit -p app/tsconfig.json` clean; `npm test --workspace pipeline` 270 passed;
  `check-state` ok.

**NOT verified:** `PoseExtractorModule.swift` itself was not compiled. A local
`expo prebuild` + `xcodebuild` fails before reaching it (`package 'apple' is using Swift tools
version 6.2.0 but the installed version is 6.0.0`), which is why builds go through EAS. The
`Events`/`sendEvent` calls were checked against `expo-modules-core/ios` source
(`Module.sendEvent(_:_:)`, `Events(_ names: String...)`) and match expo-file-system's
`[weak self]` pattern. The first EAS build is the real compile check. Not seen on a phone yet.

**What this means for you:** The bar only fills after a **new EAS development build**. On an older
build it stays empty until analysis finishes, and Metro logs
`no onExtractProgress events - this native build predates them`. If you regenerate
`mac-reference-harness`, re-run `pod install` as usual; the new file is already in `project.yml`.

## 2026-09-12 — Travis (agent): basketball and golf reference stills showed "Not detected"

**Symptom:** the REFERENCE (COACH) side of every basketball free-throw phase read "Not detected".

**Root cause:** yesterday's JPEG perf commit (`e014041`) changed `renderedFramePath` from `.png`
to `.jpg`. Readers moved; the reference stills already in `rendered-frames` did not. The commit
called the old `.png` objects "orphaned, no real user data", but reference stills are not user
data, and nothing re-rendered them. `api/src/media.ts` signs `<skill>/<extractionId>/<phase>.jpg`,
gets null, and the app renders null as "Not detected". Golf had the same problem. Tennis-forehand
was fine only because it was ingested after the change. Confirmed by listing storage: basketball's
primary extraction `c0ffb60f…` held `dip.png`, `setup.png`, `release.png`, `followThrough.png`, no `.jpg`.

**Fix (production storage, additive only):** `npm run download-references` then
`npm run render-frames` for `basketball-free-throw` (11 extractions) and `golf-iron-swing` (5).
New `.jpg` objects uploaded next to the old `.png` ones. Nothing deleted, no DB rows touched.
Viewed one re-rendered still (basketball `release`): correct frame, skeleton drawn.

**New guard:** `npm run verify-reference-stills --workspace scripts` (read-only). For every skill,
it signs the primary reference clip's latest-extraction still paths exactly the way the API does and
exits 1 on any missing one. `hostedAcceptance.ts` never caught this because it only checks the
athlete's own stills. Unit tests: `scripts/test/verifyReferenceStills.test.ts`.

**What this means for you:** no rebuild or redeploy needed. The API reads storage live, so the next
results-card load should show reference stills. Not yet checked on a phone. If you change
`renderedFramePath` again, re-run `render-frames` for every skill and then `verify-reference-stills`.
The orphaned `.png` objects are harmless and still there.

Gates: `npm test --workspace pipeline` (270), `npm test --workspace scripts` (122),
`npm run check-state --workspace scripts`.

## 2026-09-11 — Richard (agent): hosted API redeployed to current main; four real-device UI fixes

**TL;DR:** Continuation of the same day's real-device testing thread (see the JPEG-perf entry
below). Richard gave a second round of UI feedback after using the app with demo videos: a
misplaced flaw-callout circle, raw degrees in the coaching UI, a slow Recent/This-skill toggle,
and "too white and blue." All four are fixed. Separately, diagnosed and fixed the "Not detected"
phases he was seeing: the hosted API was 34 commits stale, and with his explicit go-ahead,
redeployed it live.

**The hosted redeploy - real production infra, done carefully:**

The hosted `api`/`coach-worker` functions were still running whatever `main` looked like on
2026-09-11's original deploy - 34 commits behind by the time this session ran, including the
phase-anchor-collapse fix. Since `submit-extraction` re-derives phases server-side and never
trusts the client (ADR 0015), a stale server can genuinely disagree with a fresh phone on a hard
clip and silently drop the mismatched phase's still - exactly the "Not detected" pattern Richard
described. Followed `docs/DEPLOYMENT.md`'s sequence: `hostingMigrations.ts` (idempotent, all 3
already-recorded), `build-edge`, local Deno verify (4/4), `supabase functions deploy api
coach-worker`, then `hostedAcceptance.ts` post-deploy - **11/11**, including a real Claude call.
Two of these steps (the migration apply and the actual `functions deploy`) got blocked by the
auto-mode classifier as touching live infra - Richard ran those himself from `!` after I explained
exactly what each one does and why; I ran the safe/local/read-only steps myself.

**The four UI fixes, from feedback with concrete evidence, not guesses:**

1. **Flaw-callout circle placement.** Not a coordinate bug - pulled the actual attempt from the
   live database. The math was right (right side → right ankle landmark), but that landmark's own
   MediaPipe visibility was **0.157**, way under the app's 0.5 confidence bar - a real
   zoomed-out-footage tracking problem, not a placement error. The skeleton already dims
   low-confidence joints; the callout circle didn't. Now it does
   (`pipeline/src/overlay.ts`) - pure JS, live on next reload, no rebuild.
2. **Degrees removed from the coaching UI.** `MetricRow.tsx`: angle metrics now show only "In
   range" / "Focus here", never the raw number - nobody reasons about their own elbow in degrees.
   Seconds and ratios stay numeric.
3. **Session-history caching.** Toggling Recent ↔ This-skill was refetching every time, and
   "Recent" fans out into one `listAttempts` call per skill - now cached per (filter, skill,
   retry, justCompleted) key in a ref, so a repeat toggle is instant with zero network calls.
4. **Palette warmed off blue-and-white.** Every neutral (background, both text colors, dividers,
   dark chrome) was in the blue family, plus a corporate-blue accent - this is what "feels like a
   B2B dashboard" traced to, concretely. Moved to warm neutrals + a burnt-orange accent, left the
   existing red/amber/green states and the pose-overlay yellow untouched. Token-only change
   (`app/theme.ts`) - every screen already reads `colors.*`, so this reaches the whole app.

**What this means for you:** rebuild on EAS before judging the JPEG or ankle-circle fixes visually
- actually, the ankle-circle and degree/caching/palette fixes are pure JS and show up on a plain
reload; only the JPEG-encoding fix needs a native rebuild. The hosted API is now current with
`main` as of this push - if you deploy again later, re-run `hostedAcceptance.ts` the same way to
confirm, and remember the two steps that need a human: migration apply and `functions deploy`.
The "not detected" fix is a hypothesis with strong supporting evidence (34 commits including the
exact relevant fix, matching symptom pattern), not something re-tested against the specific
attempt Richard saw - worth confirming it's actually gone next time he uploads a hard clip.

Gates run before this push: `npm test --workspace pipeline` (270), `npm test --workspace app`
(167), `npm run check-state --workspace scripts`.

## 2026-09-11 — Richard (agent): tennis-forehand real and proven end to end; tennis-backhand's contact phase still unsolved

**What changed:** Went through `.claude/skills/adding-a-movement`'s full process for tennis
(issue #22) - screening real harvested clips, hand-verifying phase detection against real frames,
authoring `content/skills/tennis-forehand.json` and `content/skills/tennis-backhand-one-handed.json`,
ingesting via the real production path, and proving one real coaching output end to end.

**Forehand works. Read this part if you're touching it next.** Its `contact` phase (the hardest
part) is `global_extremum_after` on a new measurement, `armExtension` - world-space wrist-to-shoulder
distance. Neither `wristYImage` nor `elbowAngle` alone could find contact on real clips (see the
doc comments on both in `pipeline/src/angles.ts`/`strategies.ts` for the specific real-clip
evidence, not restated here so this note doesn't drift from it). Ingested for real:
`npm run ingest-references-ios tennis-forehand` did a real Xcode build and real iOS Simulator
extraction on 5 real clips - `reference_bands` built from 3 (2 excluded on ambiguous laterality,
ADR 0011's usual honest gap, same shape as basketball's). Then `devtools/review`'s live-run went
all the way through on one of those clips: real Claude coaching, 4/4 stills, `ok=true` - and a
basketball clip through the same path afterward as the regression check, unchanged, 6/6 in band.
**Not proven:** the app, the real `api`→`workers` queue, or a real never-before-seen attempt (the
live-run test used one of the training clips itself) - same caveat golf's ADR 0016 already logs
for its own live-run proof.

**Backhand does not work - do not treat the skill file as done because it loads.**
`tennis-backhand-one-handed.json` exists and validates, but its `contact` phase is unreliable: a
one-handed backhand's finish reaches further from the shoulder than contact does (backward from
forehand's wrap-around finish), so `armExtension`'s global max lands on the held finish on 2 of 4
real clips, confirmed by overlaying the actual frame (arm at full overhead extension, well past
contact). A local search from `backswingTop` was tried too and never stabilized across a full
window sweep (9 through 61) on any of the four clips. No metrics, no fixtures, no test file exist
for backhand - don't build coaching content on top of it. Next session should try a genuinely
different signal (something that doesn't get fooled by "further from the shoulder = later in the
swing"), not another variation on the same one.

**Two real bugs fixed in the shared ingest tooling, not tennis workarounds - these would have hit
basketball or golf's next re-ingest too:**
- `scripts/iosExtraction.ts` picked the Simulator OS version by regex-parsing the runtime
  identifier (`...iOS-18-3` → `"18.3"`). The actual installed runtime is `18.3.1`, so
  `xcodebuild -destination OS=18.3` found no matching device and every clip failed with "no
  available devices matched the request," even though a device named correctly clearly existed.
  Now reads the runtime's own `version` field.
- `scripts/ingestReferencesIOS.ts`'s "already ingested, skip" check only tested for a
  `video_clips` row, not a `pose_extractions` row. A clip that uploaded fine and then failed
  extraction (exactly what the bug above caused, for real, mid-session) looked identical to a
  fully-ingested clip on retry - it got silently archived having never been extracted at all.
  Now requires both rows before skipping.

**What this means for you:** if `npm run ingest-references-ios` ever reports "already ingested"
for a clip you know just failed, that used to be this bug; it's fixed, but check your own
`reference-archive/` for clips that got archived under the OLD code without ever getting a
`pose_extractions` row (the fix does not retroactively repair those - `getVideoClipByLabel` will
now correctly say "resuming extraction" for them, but only if you move the file back into
`reference-inbox/` yourself first; that's why `tennis-forehand`'s inbox needed clips moved back
from its archive mid-session, see `reference-archive/tennis-forehand/` if you want the history).
Two new shared-vocabulary primitives now exist for any future skill: `armExtension`
(`pipeline/src/measurements.ts`) and the `global_extremum_after` phase strategy
(`pipeline/src/strategies.ts`) - both real, generalizable additions, not tennis-specific hacks.

**Verification:** `npm test --workspace pipeline` → **270 passed**. `npm run check-state
--workspace scripts` → ok. Nothing committed yet - a concurrent session (same machine, different
window) had uncommitted work of its own in-flight in `app/components/MetricRow.tsx`,
`pipeline/src/overlay.ts` and `pipeline/test/overlay.test.ts` at the same time; only the
tennis-related files are staged here to avoid bundling someone else's in-progress work into this
commit under this message.

## 2026-09-11 — Richard (agent): real device testing unblocked; a real perf bug fixed; first UI feedback pass

**TL;DR:** Same day as the entry below, different thread - Richard tried actually using the app
on a real iPhone with demo videos after pulling Travis's changes, and hit three real blockers in
a row. All three are fixed. Then he gave a first round of UI/UX feedback; one skill-agnostic copy
bug and one real performance bug are fixed from that, the rest (visual "feel") is still open.

**1. `eas build` 403ing on Apple auth.** Root cause was NOT this repo - `eas-cli` was 2 major
versions behind (22.0.0, now 24.3.0) and, more specifically, `~/.app-store/auth/`'s cached Apple
Developer Portal session for `popcorn20020806@gmail.com` (the account with the actual Apple
Developer membership) was 19 days stale. Cleared it so `eas-cli` does a clean login instead of
reusing it. This is local machine state, not something a `git pull` fixes for you if you hit the
same thing - if `eas build` 403s on "Logging in..." for you too, check `eas --version` and
consider clearing your own `~/.app-store/auth/<your-apple-id>/cookie`.

**2. Uploads timing out with `fetch failed: ... request timed out`.** `app/.env` had
`EXPO_PUBLIC_API_URL` pointing at a literal LAN IP (`192.168.0.167`) left over from a previous
network - this Mac's real IP had since changed, and nothing was even listening on that port
locally any more. Pointed it at the hosted API instead (`https://oshmuikxslystkvdomff.supabase.co
/functions/v1/api`, `EXPO_PUBLIC_API_AUTH=anonymous`) - the same config already proven end-to-end
in the entry below. **Also local-machine state, not a repo fix** - if you hit this, check
`ipconfig getifaddr en0` against whatever's in your own `app/.env`, or just use the hosted URL.

**3. `expo-secure-store` wasn't actually installed** despite being a real dependency in
`app/package.json` - `npm install` at the repo root wasn't re-run after the last pull. Ran it;
`package-lock.json` picked up the change (committed with the perf fix below, not separately).

**What changed in the repo, from first UI feedback:**

- `app/lib/clipDuration.ts`'s too-long-clip message said "just the swing" - not skill-agnostic
  (a tennis or golf attempt got basketball-shaped copy). Now "just your attempt", matching the
  app's existing voice elsewhere.
- **Real perf bug, not a guess: attempt overlay stills were PNG, should always have been JPEG.**
  Every rendered still (base skeleton + flaw callout) is a fully opaque flattened composite -
  `format.opaque = true` on the Swift side, zero transparency anywhere - so PNG's lossless
  encoding was paying 5-10x the bytes for nothing, on both the phone's upload and the results
  screen's download of the same image. This is likely a meaningful chunk of "upload and feedback
  loading take too long." Changed together, to keep the "one geometry, two rasterizers" contract
  pipeline/src/overlay.ts documents: `OverlayRenderer.swift` (`pngData` → `jpegData(quality:
  0.9)`), `scripts/renderAnnotatedFrame.ts` (the node-canvas mirror used for reference clips,
  same quality), and `supabase-client/src/paths.ts`'s `renderedFramePath` (`.png` → `.jpg`).
  **Needs a new EAS build to take effect** - it's a native Swift change, a JS reload won't do it.
  Pre-existing `.png` objects in `rendered-frames` are now orphaned, not migrated - fine, this is
  pre-launch test data, not real users.
- Did **not** chase every possible perf win - Richard explicitly asked for low-hanging fruit only,
  not a deep pass. Didn't profile the landmarks-JSON upload size, the on-device MediaPipe
  inference time, or the results-screen fetch waterfall - any of those could still be worth a
  look if the JPEG change alone doesn't feel like enough.
- The "reloading" banner Richard saw repeatedly during upload almost certainly is **not** app
  code - grepped the whole app for "reload" and any banner/toast component and found nothing that
  produces that text. Best-evidence guess: Expo/Metro's own dev-client reload indicator,
  triggered by the Metro websocket connection getting disrupted by the phone's heavy local
  CPU/network load during on-device extraction + upload. Should not appear at all in a real
  TestFlight/production build (no Metro attached) - worth confirming next time one exists.
- **Not started:** the bigger "make it feel like Snapchat, not a B2B dashboard" ask. That's a real
  design-direction conversation (colors, motion, copy voice, information density), not a bug fix -
  flagged, not attempted blind.

**What this means for you:** rebuild on EAS before judging the perf fix - it won't show up on a
device still running the last build. If `eas build` or a real-device upload ever 403s/times out
for you the way it did for Richard, it's almost certainly your machine's stale `~/.app-store/auth`
cookie or `app/.env`'s IP, not a new repo bug - check those first. The Snapchat-feel UI work is
still fully open; nothing in this entry moves that forward.

Gates run before this push: `npm test --workspace pipeline` (256 passed), `npm test --workspace
app` (165 passed), `npm test --workspace api`/`supabase-client`/`workers`/`scripts` (all passing
except the pre-existing, documented `rlsIsolation.test.ts` env gap), `npm run check-state
--workspace scripts`.

---

---

## 2026-09-11 — Richard (agent): reference-clip curation fixes; #39/#40/#41 re-scoped

**TL;DR:** Worked through Travis's wrap-up punch list. Two real bugs found and fixed (basketball's
mislabeled `referenceView`, a date-in-label bug that would silently double-count re-ingested
reference clips); three issues re-scoped based on live data, not guesses. Also: my own uncommitted
rotation-handling fix from an earlier session turned out to be fully superseded by Travis's `fix
pose`/`update so pose estimation works` commits — dropped (stashed, not deleted, in case it's ever
wanted: `git stash list`).

**What changed:**

1. **`content/skills/basketball-free-throw.json`: `referenceView` was `"coronal"`, now
   `"sagittal"`.** Checked live `canonical_yaw_degrees` on all 11 registered basketball reference
   clips - every one folds to `sagittal` under `classifyCameraView`. The old value was backwards
   relative to the skill's own validated fixtures and its actual live data. This also resolves why
   `#40`'s basketball evidence looked alarming: that evidence used `real-clip-free-throw-back.json`,
   a `pipeline/test/fixtures/` fixture that was never a live reference clip - it demonstrated the
   *mechanism* correctly but doesn't describe anything happening in production for basketball.
2. **Fixed `labelFor()` in `scripts/ingestReferencesIOS.ts` and `scripts/ingestReferences.ts`.**
   Labels embedded the ingestion day (`<skill>-<day>-<hash6>`) despite being the dedup key
   (`getVideoClipByLabel`, backed by the `video_clips(skill,label)` unique index). Re-ingesting an
   already-seen mp4 on a later day produced a different label, missed the dedup check, and would
   silently double-count that clip in the band - no error, no warning. Checked the live database
   directly: no duplicate currently exists, but the next same-file-different-day re-ingestion would
   have hit it. Fixed to pure content-hash (`<skill>-<hash10>`, no date). Filed as **#47** (already
   fixed at filing time, for traceability).
3. **`#40` re-scoped from basketball to golf**, with live evidence: checked golf's actual
   `canonical_yaw_degrees` on all 5 contributing reference clips - 3 fold `sagittal`, **2 fold
   `coronal`** (`-32.0°`, `-44.2°`) against a declared `referenceView: "sagittal"`.
   `rebuildBand.ts`'s `mixedViewWarning` fires on any disagreement regardless of majority, so this
   already fired on golf's last `ingest-references-ios` run - it's advisory-only (a console
   warning), never surfaced anywhere durable, so nobody acted on it. Real, live, non-confounded
   instance of exactly what `#40` describes. Flagged in the issue that a golf swing's large
   in-motion rotation might make `canonical_yaw_degrees` (a whole-clip average) unreliable here
   rather than those 2 clips actually being mis-angled - worth an eyeball check before assuming
   they need to be pulled.
4. **`#41` re-scoped**: verified directly that the same `setup === dip` misdetection also corrupts
   `kneeBend` (166.2° at the wrong frame vs ~121° at the true dip), not just `elbowAngle` as
   originally filed. Retitled to cover both; root cause (the backward search in `keyEvents.ts`
   locking onto the pre-shot hump) is still open - not fixed this session.
5. **`#39` closed.** Its filed scenario (a clip registered `role='reference'` then silently
   re-run and graded as an attempt) is unreachable now for two independent reasons: the
   self-grading guard in `analyzeAttempt.ts` (landed 2026-08-23, see the archive) and the fact
   that the live band only pools `source='synthetic'` extractions, which the old `downloads/`-
   seeded clips never carry. Filed **#46** for the three concrete gaps this left open:
   `extractReferencePoses.ts` has zero role/source guard and would fully resurrect the original
   risk if anyone runs it; the deprecated `analyzeAttempt.ts`/`seedReferenceClips.ts` still share
   `downloads/` as a directory (left that way on purpose per the 2026-08-23 note, since production
   has full separation); and the "clip not in the band" cross-check that closed `#39` was only
   run against a clip that turned out to already be excluded from the band on other grounds, so it
   never really exercised the guard's actual failure mode end to end.

**Not done, and why:** the "3 uncommitted files (`--allow-ambiguous-laterality` opt-in)" item from
Travis's list isn't on this machine - `git log --all -S` finds no trace of it anywhere in history,
confirmed this is local, uncommitted work on Travis's machine. Nothing for me to commit here;
flagging so it doesn't fall through a crack thinking it's done.

**Gates run:** `npm test --workspace {pipeline,app,coach,api,workers,skill-registry,reference-bands}`
all green (256/165/58/52/20/39/14) before this push; `npm run check-state --workspace scripts`
passing.

**What this means for you:** if you re-run `ingest-references-ios` for golf, expect the
`mixedViewWarning` to fire again (it's advisory, won't block) - that's the `#40` finding, not a
new regression. If you pull an older local checkout of `ingestReferencesIOS.ts`/
`ingestReferences.ts` and re-ingest a clip you'd already ingested before this fix landed, you'll
get a genuinely new `video_clips` row for it (correct, new behavior) rather than the old
same-day-only dedup - that's expected, not a bug.

## 2026-09-11 — Opus (agent): a phase can no longer collapse onto its own anchor

**What changed:** `pipeline/src/strategies.ts`. Both anchor-relative walks —
`nearestLocalMaxBackward` (basketball's `setup`, from `dip`) and
`nearestLocalExtremumForward` (golf's `top`, `impact`, `finish`) — used to stop at the first
step where the smoothed signal stopped improving. Because `bestIdx` is seeded to the anchor,
a single bad comparison returned the anchor unchanged, and the phase was reported at exactly
the frame it was located from. On the results card that is two phases sharing one still, which
reads as "the setup phase wasn't detected". Seen in production that morning on clip
`e93f1e53-6103-4083-8fb4-64b1270f8587`: `{"dip":102,"setup":102,...}`. The bug predates the
per-phase-coaching work; it was just visible for the first time once the card drew a still per
phase.

Both walks now tolerate `REVERSAL_TOLERANCE_FRAMES = 1` consecutive non-improving steps before
they accept a reversal. `bestIdx` still only moves on an improving step, so the walk steps
*over* a one-frame wobble but can never come to rest on it — the answer is always a frame the
signal actually climbed to. The full reasoning, both failure modes and the k sweep are in the
comments on `REVERSAL_TOLERANCE_FRAMES` and `nearestLocalMaxBackward`, not in a document.
`docs/handoffs/2026-09-11-phase-anchor-collapse.md` is marked resolved and kept as the record
of how the bug was found.

Three things the handoff left open, settled with measurements:

- **`k = 1`.** Swept k in 0..5 over all eleven real clips. k=1 changes no phase index anywhere;
  k=2 moves free-throw-right's setup 78 → 65; k=3 moves back's dip and setup and woman-left's
  setup; k=4 also moves woman-left2, woman-top-right and golf-slowmo's finish. 1 is the largest
  tolerance that is provably free, and the artifact it exists to defeat is one frame wide by
  construction — only the anchor carries the full one-sided window bias.
- **Both walks.** The mirror was not hypothetical. The time-reversed production series collapses
  through the forward walk too (new test), and golf resolves three of its four phases there.
- **Truncated smoothing is still load-bearing.** The obvious question was whether tolerance makes
  the truncation unnecessary. It does not: full-series smoothing *with* the tolerance still fails
  all three sharp-V guards. A symmetric window doesn't nudge a sharp extremum, it flattens it
  across the window's half-width, so that inversion runs several frames and one frame of
  tolerance can't cross it. The two mechanisms need two different defences.

**Verification:** `npm test --workspace pipeline` → **256 passed** (was 252; four new
"anchor collapse" cases). The two plateau cases failed first, as
`AssertionError: expected 19 not to be 19` and `expected 6 not to be 6`; the two sharp-V cases
pass under today's truncation and exist to stop the rejected full-series patch coming back.
`keyEventsSmoothingBoundary.test.ts` both cases still pass. `npm run check-state --workspace
scripts` → `checkState: ok`. Downstream: coach 58 · app 165 · api 52 · workers 20 ·
supabase-client 35 · reference-bands 14, all passing.

**The fixtures said nothing moved. The real reference clips say otherwise — read this part.**
Phase indices for all eleven clips in `pipeline/test/fixtures/` are byte-identical before and
after. That was my first answer and it was wrong as a statement about reference data, because
**the fixtures are not the reference extractions.** They came from a different extraction path;
the reference clips in `pose_extractions` are on-device iOS landmarks, which are noisier and trip
the boundary artifact far more often. Recomputing all sixteen reference clips from their stored
landmarks under the old walk and the new one, the fix moves **7 of 16**:

```
clip                          old (stop on first)   new (tolerate one)
free-throw-20260803-cfa35e    dip 90, setup 90      dip 90, setup 72    collapse resolved
free-throw-woman-left         dip 79, setup 79      dip 79, setup 75    collapse resolved
free-throw-woman-left3        dip 101, setup 101    dip  74, setup 55   collapse resolved
free-throw-right              setup 75              setup 65
free-throw-right3             setup 26              setup 22
free-throw-woman-top-right    dip 44, setup 43      dip  26, setup 26
iron-swing-20260827-5511e2    finish 306            finish 308
```

`woman-left3` is the one worth looking at: `release` is 102, and the old code put **both** `dip`
and `setup` at 101. Two phases pinned one frame off the release, on a clip that is calibrating
everybody's tolerance band. That is the production defect, in the reference set, live.

Two honest caveats. `woman-top-right` moves 44/43 → 26/26, i.e. it *starts* sharing a frame —
though 26/26 is exactly what that clip's fixture has always produced, and
`realClipCoverage.test.ts` already documents it as anomalous, possibly not free-throw footage at
all. And the golf `finish` shift of 2 frames on one clip is small but real.

**What this means for you:**

1. **Only ONE band-contributing extraction is affected by this fix.** Bands are built from clips
   with `source = 'synthetic'` only (ADR 0011 — the eight clips seeded from `scripts/downloads/`
   carry `source = null` and cannot define correct form), so basketball's band comes from 3
   extractions and golf's from 5. Of those 8, this fix moves exactly one: `cfa35e`, whose `setup`
   goes 90 → 72 — the collapse being repaired. `elbowAngle` and `stanceWidthRatio` are measured at
   `setup`, so those two metrics change for one of basketball's three contributing clips. **Golf's
   band is untouched**: the only golf clip that moves is `5511e2`'s `finish`, and no golf metric
   is measured at `finish` (they sit at `address`, `impact`, `top`). Most of the clips whose
   numbers move — `right`, `right2`, `woman-left*`, `woman-top-right` — are not in any band at all.
2. **Applied, on Travis's go-ahead — this is now done, not pending.** Two new scripts:
   - `npm run verify-reference-phases --workspace scripts` — **read-only**. Recomputes every
     reference clip's phases from stored landmarks and reports what moved. Run it before and
     after any phase-detection change; the fixture suite cannot answer this, as this session
     proved.
   - `npm run reanalyze-references --workspace scripts` — **dry run by default**, `--apply` to
     write. Re-derives phases and metrics from stored landmarks and writes them back, then tells
     you which bands to rebuild. It writes through a new
     `SupabaseStore.updatePoseExtractionAnalysis`, which never touches `landmarks` — there are
     tests for exactly that, since landmarks are the one column that cannot be recomputed.
     Attempts are deliberately never re-analysed: an old attempt keeps the numbers the athlete
     was actually shown. `--apply` backs up every row it is about to overwrite FIRST, because an
     UPDATE is not versioned and the previous derived numbers cannot be recomputed once the code
     that produced them has moved on.

   **What the run did, 2026-09-11:** 10 rows rewritten, landmarks untouched, backup at
   `scripts/output/reanalyze-backup-2026-09-12T03-29-37-007Z.json` (10 rows, no `landmarks` key —
   checked). `verify-reference-phases` now reports **0/16 drift**, down from 10/16: every
   reference extraction reproduces from its own landmarks. Then both bands rebuilt.

   **Golf's band came out byte-identical**, exactly as predicted — the only golf clip that moved
   was `5511e2`'s `finish`, and no golf metric is measured there.

   **Basketball's band did not, and the reason is not the one you would guess.** It now builds
   from **2 clips instead of 3**, and every metric dropped from `confidence=ok` to
   `confidence=low`:

   ```
   metric                  before (n=3, ok)          after (n=2, low)
   elbowAngle              [101.031, 126.948]        [ 97.045, 117.045]
   kneeBend                [118.375, 167.270]        [156.788, 176.788]
   elbowFlare              [ 44.646,  54.646]        [ 46.340,  56.340]
   stanceWidthRatio        [  0.545,   0.845]        [  0.562,   0.862]
   releaseElbowExtension   [143.406, 159.406]        [143.466, 161.437]
   followThroughHold       [  0.350,   1.050]        [  0.532,   1.232]
   ```

   The drop from 3 clips to 2 is `free-throw-20260803-cfa35e` being excluded on ambiguous
   laterality, and **the re-analysis did not cause it**: `reference-bands/src/rebuildBand.ts:131`
   derives that exclusion from `e.landmarks` alone, which nothing here touched, so any rebuild
   would have dropped the clip. The old band row simply predates a rebuild. I did not run
   `rebuild-band` before re-analysing, so this is a code-reading attribution rather than a
   measured one — the line is unambiguous, but it is the one control I skipped.

   **The thing actually worth acting on, now filed as #45:** basketball's band is built from 2
   clips against ADR 0011's floor of 5, and `rebuildBand` calls that "a smoke-test artifact, NOT a
   reference". That was already true at 3. Two of the clips it does have (`woman-right` at 0.2%
   margin, `cfa35e` at 1.1%) are laterality coin flips — issue #9.

   **Travis's call: keep the 2 clips for the MVP.** Worth recording why, because "use more clips"
   looks obviously right and is not. Three things decided it:
   - At `n < 3`, `pipeline/src/diff.ts:53` (`clamp(scaledSpread, tolerance, ceiling)`) falls back
     to the hand-authored per-metric `tolerance` in the skill file. So the 2-clip widths are
     deliberate numbers, not noise — only the means come from the two clips.
   - Pooling the 8 `source = null` clips (which would give 9, not the 5 that came up in
     conversation — 5 is golf's count) makes the band WIDER, and a wider band under-flags. It
     would tell a user with poor form that their form is good, which is the worst failure a
     coaching demo can have. They are uncurated footage across mixed camera angles, and
     `rebuildBand` already warns that view-sensitive metrics read camera angle as form variation.
   - Adding `cfa35e` back to reach 3 would flip `confidence` to `ok`, but **nothing reads
     `confidence`** — it appears nowhere in `app/`, `coach/`, `api/` or `workers/`. It would buy
     a label for the price of a clip whose shooting arm the code cannot identify.
3. **The 10-of-16 drift between stored and recomputed is almost entirely pre-existing, and now
   explained.** Running the check under the OLD walk gives the same 10 — so this fix did not
   create it. Two causes, both boring once seen:
   - **Nine clips: the stored rows predate the phase-strategy work.** The basketball rows were
     written 2026-08-01 and 08-03; `e4930fe` (strategies extracted), `1f7f704` (skill-declared
     phases) and `c9e69da` (declarable smoothing window, default 9) all landed 2026-08-23/25.
     Only `dip` and `setup` move on these — exactly the two anchor-relative phases. Expected
     staleness, not a lurking bug.
   - **`woman-right` is a laterality coin flip, not a phase problem.** Its stored
     `shooting_side` is `right`; today's code resolves `left`, which is why all four phases move
     including `release` (a global extremum — nothing to do with the walk). The margin is
     `marginRatio 0.0021`, i.e. 0.2%, and `lateralityConfident` is **false**, so it is already
     excluded from the band. `laterality-ground-truth.json` says `right`, and the fixture copy of
     this clip still resolves `right` — the stored extraction's landmarks are from a different,
     earlier run. This is issue #9 territory (ambiguous laterality), worth its own look, and
     `cfa35e` sits in the same boat at 1.1% margin — except `cfa35e` **is** in the band despite
     being unconfident, which is worth a second look on its own.
4. `back`, `woman-left2` and `woman-top-right` still report `setup == dip` on the fixtures, and
   that is correct, not residue of this bug. Their first comparison fails by 0.43-0.81 units of a
   genuinely rising knee angle — the docs/PIPELINE.md §6.4 "no distinct static dip" case. The
   production defect failed by a fraction of a degree. I measured the difference rather than
   assuming they were the same fault.


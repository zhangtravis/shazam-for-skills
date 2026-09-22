# Results page: visual feedback exploration

Status: comparison-first layout selected by Travis; real-footage prototype ready for review, 2026-09-20.

## Workspace and evidence

This planning worktree starts at `374f063` from `worktree-results-feedback-redesign`,
which already implements replay, ghost overlays, collapsed breakdowns, and shorter coaching.
The original worktree and main remain untouched. Main has uncommitted work; its initial
`git pull` failed for that reason. GitHub issue lookup was unavailable due to network access.
This first pass is based on source and existing design documents, not a live visual review.

## Problem to solve

An athlete should understand where to look, what happened, and what to try next without
reading several competing descriptions. Reducing word count alone cannot prove comprehension.
The current main card repeats the focus through tags, headline, correction, phase feedback,
and metrics. The existing redesign collapses much of that but still needs usability validation.

## Candidate directions

| Direction | Primary visual | Strength | Main uncertainty |
| --- | --- | --- | --- |
| Focused replay (initial recommendation) | Own clip paused at one relevant moment, with one localized annotation | Preserves context and directs attention | Can each supported correction be expressed honestly with the measured data? |
| Guided comparison | Own attempt beside a framed reference at the same phase | Shows an example of the desired motion | Two bodies are small on a phone; different views and styles complicate comparison |
| Ghost overlay (existing prototype) | Reference skeleton aligned over own paused frame | Makes pose differences prominent | Alignment cannot remove camera perspective or body-proportion differences; apparent gaps may not be technique errors |

Try a localized highlight first. A circle says where to look, not what to change; it needs
a short cue or a supported directional illustration. Do not turn arbitrary reference-joint
displacement into a correction arrow. When an instruction is about timing, use replay; when
it concerns a position, use a clear freeze frame; when an example is necessary, expose a reference.

## Proposed hierarchy to discuss

1. Large own-video or still view, initially focused on the most useful supported correction.
2. One plain-language cue adjacent to the relevant body region or directly beneath the image.
3. Simple phase navigation with visible selected state and text labels.
4. One primary action: Record next rep.
5. Show example and Explore breakdown as secondary actions, with measurements inside details.

Illustrative cue only, not a diagnosis: "Keep a soft bend in your elbow."
Avoid an overall score unless its meaning and usefulness can be demonstrated.
A clean attempt should acknowledge what was measured successfully without inventing a fault.
Unmeasured or uncertain phases must remain distinguishable from good technique.

## Evaluate with real examples

Compare mockups using the same real attempt and the same underlying coaching.
Show each briefly, then ask: Where is the issue? What will you do differently? Which moment?
Success means correct answers without opening a paragraph, not merely fewer visible words.
Check a clean attempt, a flagged attempt, uncertain tracking, pending coaching, and unavailable video.
Check phone size, enlarged text, reduced motion, screen-reader labels, and non-color status cues.
Do not claim the new direction works until visually reviewed and tested with these examples.

## User direction and proposed organization

Travis wants all three jobs: quick next-rep feedback, technique study, and comparison with a
good example. None should be omitted. The following organization is proposed, not approved:

- Default view: own replay and one actionable cue, immediately useful between reps.
- Compare control beside the replay: show the reference at the same selected phase.
- Explore breakdown below: phase-specific explanations and measurements on demand.

Keep the selected phase consistent across replay, comparison, and details. Returning from
comparison should preserve playback position. Avoid three disconnected pages or three equally
prominent panels competing on a small screen.

Next discussion: should comparison be visible immediately or available through an obvious
Show example control? Compare both layouts with the same real clip before deciding.

## References

- Existing design: ../../superpowers/specs/2026-09-19-results-feedback-redesign-design.md
- Apple feedback: https://developer.apple.com/design/human-interface-guidelines/feedback
- Apple motion: https://developer.apple.com/design/human-interface-guidelines/motion

Apple's guidance supports contextual, accessible feedback and purposeful optional motion.
The product recommendation and ghost-overlay concerns above are our design judgments.

## Visual comparison created

`layout-comparison.html` presents both proposed layouts with matching content and interactive
phase selection, comparison toggles, and breakdown disclosures. Poses and coaching are
illustrative; no footage is diagnosed. Both designs support all three requested jobs.

Validation: `node --test /private/tmp/shazam-results-ui-brainstorm/docs/design/results-ui/layout-comparison.test.cjs`
run from the main checkout to resolve its installed Playwright dependency: 1 test passed,
0 failed. Covers both initial layouts, all four synchronized phase selections, comparison
and details toggles, prototype camera explanation, no browser runtime errors, and no
horizontal overflow at 320, 390, and 736 pixels. Desktop screenshot inspected visually.
No production application code changed; pipeline gates were not run for this design preview.

## Layout selected by Travis

Travis selected **B: comparison first** after viewing both interactive mockups.
The default results view should show the athlete and reference together at the same selected
phase, followed by one actionable cue. Phase navigation and the deeper breakdown remain
available, preserving all three jobs: next-rep feedback, comparison, and technique study.
A secondary focus-on-my-video control can enlarge the athlete view.

This selects the layout direction only. The illustrations do not validate legibility with real
footage, camera compatibility, or coaching accuracy. Next, review the layout with real athlete
and reference frames on a phone-sized surface before implementing the production screen.
The ghost-overlay-first recommendation in the older spec is superseded for this exploration.

## Real-footage validation

Created `real-footage-browser.html` (standalone) and `real-footage-comparison.html` (inline).
Sources: IMG_1015 phone forehand and stored forehand-a8749840ad Alcaraz reference. Existing
pipeline phase detection selects each moment; `app/lib/bodyFrame.ts` computes proportional
body crops. Source frames are extracted locally with FFmpeg; no footage is uploaded or altered
with generative tools. Exact timestamps and crops are in `real-frames/provenance.json`.

The prototype reads the current main checkout's pipeline and fixture files during generation,
including its existing uncommitted pose work; none of those source files are changed. It writes
all results in this planning worktree. Re-generation needs those same source files and local
clips. Generated previews embed the eight JPEG images and require no server or network.

All four phases, image enlargement, return-to-comparison, breakdown disclosure, camera-action
placeholder, and image error recovery are tested. `node --test
/private/tmp/shazam-results-ui-brainstorm/docs/design/results-ui/real-footage.test.cjs` from the
checkout with Playwright installed: **2 passed, 0 failed**. Screenshot-reviewed contact and
finish at 390px; no horizontal overflow at 320, 390, or 736px. The contact frame is a detector
estimate, not manually confirmed ball contact; the finish follows the detector's wrist-height
criterion, not necessarily the end of the follow-through.

Design finding: two full bodies fit the phone comparison, but fine elbow detail benefits from
tap-to-enlarge. Camera differences remain visible and are disclosed. Copy is neutral observation
prompting, not a new assessment. Production integration and user review of this real-footage
version remain pending. Pipeline gates were not run because production code was unchanged.

## Pose-overlay preview

Added actual per-person pose landmarks to the embedded frame data and rendered them through
the same photo crop transform. The existing pipeline connection list supplies topology;
facial and finger segments are omitted for clarity. Visibility below 0.5 suppresses a point
and its connected lines. At Contact only, the hitting shoulder–elbow–wrist segments and elbow
circle are highlighted in yellow on both bodies. This focus is a design demonstration, not
a finding from the coaching pipeline. Unknown laterality or unavailable/offscreen elbows
produce no circle. The checkbox hides all pose graphics and preserves its state during phase
changes. An image failure also hides its overlay.

Validation: `node --test /private/tmp/shazam-results-ui-brainstorm/docs/design/results-ui/real-footage.test.cjs /private/tmp/shazam-results-ui-brainstorm/docs/design/results-ui/pose-overlay.test.cjs`
from the dependency-equipped checkout: **5 passed, 0 failed**. Checks include crop projection,
real contact alignment, confidence filtering, both handedness mappings, missing data,
checkbox behavior, phase switching, enlargement, image failure and recovery, and responsive
fit. Contact comparison and enlarged-athlete screenshots inspected. Updated standalone preview
opened in Chrome. All changes remain in `codex/results-ui-brainstorm`; no production code changed.

## Approved implementation — 2026-09-21

Travis approved the real-footage circle plus pose design and asked to build it.
The Expo card now implements it in the isolated worktree. Unlike the prototype's fixed
contact highlight, production circles come from the selected phase's actual priority joint.
See [implementation-plan.md](implementation-plan.md) for checks and rollout limitations.

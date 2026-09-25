# Traps, with the evidence that earned them

Everything here cost real time on golf (2026-08-23 to 2026-08-30). Each entry names what
happened, not just the rule.

## Detection and measurement

**A global extremum is not automatically an anchor.** Golf's hand height has two maxima (top,
finish) and two minima (address, impact). Across five real down-the-line clips they separate
by as little as 0.014 normalized units, and on `rory-5m32s-5m52s` they **invert** (top 0.181
vs finish 0.210). Any anchor comparing two extrema's magnitudes is a coin flip there. Golf
anchors on `initial_plateau` - shape and position - and walks forward. 5/5 clips within 3
frames of ground truth, 9 on the slow-motion one.

**`SMOOTHING_WINDOW = 9` is basketball's number.** Sized for a ~1.7s free throw at 24fps. On
golf, window 9 collapses address/top/impact onto frames 216/217/220 on one clip. Measured
sweep: 9 -> 1/4 correct, 13 -> 1/4, 17 -> 3/4, 21/25/31/41 -> 4/4. Golf declares 25 - mid
plateau, not one step from the cliff.

**A hardcoded phase name crashes any skill without it.** `computePhaseMetrics` read
`phases.release` for every `unit: 's'` metric. `holdFrom` replaced it. Suspect every constant
you touch: two of golf's five vocabulary additions exist purely because a correct-looking
constant encoded a basketball assumption that was invisible while one skill was in the
registry.

**`visibility` on a `baselinePhase` metric is a false claim, not a harmless extra.** That
branch reads both phase frames directly and never calls `bestVisibleFrameNear`. Three inert
`visibility` declarations sat undetected in golf's first authored version. `validateSkill` now
rejects them outright.

**A geometric signal is not a visibility signal.** `torsoLengthImage` is a length, not a 0..1
tracking-quality score, so it cannot meet `bestVisibleFrameNear`'s `MIN_VISIBILITY` threshold
meaningfully. `torsoVisibility` was added for that role.

## Clips

**Harvested clips are UNREVIEWED and at least one will be unusable.** `pga-11s-24s.mp4`
collapses `address` and `top` both onto frame 1, so `handHeightAtTop` measured exactly 0
against a reference of 1.70. **Not a detector bug** - the curated `rory-0s-7s` resolves all
four phases on the same code. Watch clips before trusting their output.

**`scripts/harvest-inbox/` is not `scripts/reference-inbox/`.** Nothing in harvest-inbox is
curated, and nothing there should be pointed at ingest directly. Hand-copy keepers.

**Never put clips in `scripts/downloads/`.** Both `seedReferenceClips.ts` and
`analyzeAttempt.ts` read it, which is how a clip once became both a reference and an attempt
graded against itself (issue #39).

**The band is `[min, max]`, so one bad clip is not diluted, it defines an endpoint.** A single
clip with a 40 degree elbow against real form of 85-95 gives a band of `[40, 95]`, after which
every user passes and coaching for that metric goes silent with nothing reporting it. Minimum
5 clips; below that ingest warns loudly.

## Screening harvested footage

Measured 2026-09-06 while screening volleyball spike footage.

**MediaPipe Pose returns ONE person and does not track identity.** In footage with a second
body the extraction can become an extraction of someone else, with confident landmarks
throughout. A hard switch shows up as a one-frame teleport. **A slow one does not:** on
`Dd81zHyH8QU` the tracked body moved between two people over roughly twenty frames at ~0.036 of
frame width per step - under any per-frame threshold loose enough to survive a real jump.
`continuityReport` (`scripts/clipScreening.ts`) says so in its own doc comment, and
`scripts/test/clipScreening.test.ts` has a test named for the limitation so nobody "fixes" the
threshold and trusts the check. **Only `overlayFrames.ts` settles it. Look at the pictures.**

**Multi-pose selection runs in the PRODUCTION extractor, not just the Python one.**
`PoseExtractionHarness.extract` takes `numPoses` (Swift, shared by the phone module and
`mac-reference-harness/` via project.yml, not copied), every detected person is carried in each
frame's `poses`, and the TypeScript side picks the athlete with `pipeline`'s
`selectMovingTrack`. Verified end to end through the Simulator on a real two-person clip
(2026-09-15): `142 frame(s) held more than one person; kept the one that moves (56/301 frames,
path 0.579, vertical 0.187)` - agreeing with the Python extractor's own reading of the same
clip (0.574 / 0.188) to three decimals, from separate code. Reference clips default to 2 poses
(`scripts/iosExtraction.ts`), a real attempt on the phone to 3
(`app/lib/onDeviceExtraction.ts`, where the user films wherever they train).

**`num_poses: 1` hides the problem rather than causing it.** The extractor defaulted to one
pose, so a clip with a hitter and a setter produced a single confident track and no hint that a
choice had been made. Re-extracting `JZMumTtAe5s` with `--num-poses 4` found a second body in
155 of its 301 frames - they were always there. Extract every pose whenever more than one person
is in shot, then choose (`scripts/selectMovingSubject.ts`).

**Rank candidate people by per-frame SPEED, never by total distance.** On `JZMumTtAe5s` the
blocker shuffling in the foreground for all 301 frames accumulated a longer path (1.023) than
the hitter who ran in and jumped during 88 of them (0.680), so a total-distance ranking picked
exactly the wrong person. Per-frame speed separates them 0.0034 to 0.0077. The coverage floor
matters too: one repetition is a small share of an instructional clip (the hitter in
`CSIhUzuAVAM` covers 16% of detected frames), so a 20% floor excluded the athlete being looked
for. It is 10% now.

**A subject too small in frame is not detected at all, and no extractor setting fixes it.**
`CSIhUzuAVAM` with `--num-poses 4` produced ZERO frames holding a second pose - the approaching
hitter is simply too small for the detector. Cropping in on him (`cutSegment.ts --crop`) makes
him large enough, after which he is detected and selected normally. Crop first, then extract.

**A cross-dissolve looks exactly like an identity switch in the numbers, and is not one.** On
that same clip the tracked hip drifted 0.582 -> 0.825 and then landed at 0.104, which reads as
the extraction wandering onto a bystander. Overlaying the frames showed the skeleton locked
correctly on the spiker at f760 and f850, and the anomaly at f940 was the video **dissolving
into the next shot**. The clip was fine; the range simply had to end before the transition.
This was diagnosed wrongly from numbers first and corrected only by looking - which is the
whole argument for step 4 of Phase 1.

**Two differently-worded harvest queries returning the same videos means the niche is
exhausted, not that the query was bad.** A second targeted query returned five of the same six
videos plus one new. Three usable sources, all from one producer, one athlete, one gym - a band
built from those is one man's form with near-zero variance, which is the degenerate case
`aggregateToleranceBand` warns about (flags essentially every attempt as wrong). Check clip
supply BEFORE doing extraction work, not after.

**An athlete who crosses the frame breaks two things quietly.** Measured hip travel: 0.345 of
frame width on one volleyball clip, 0.748 on another, against a few percent for golf. Raw
image-x displacement metrics then measure where he ran rather than how he moved, and
`torsoLengthImage` - the normalizer that is supposed to cancel camera distance - itself swung
0.175 -> 0.545 as he approached the net. `probeMovement.ts` prints the travel figure and warns
past 0.15.

**A Phase 1/2 instrument has to live in `scripts/`.** A script under a scratch directory cannot
resolve `pipeline` or `skill-registry`; workspace deps only resolve inside the repo. Two tools
were written twice before this was obvious.

**ffmpeg may be built without `drawtext`** (no libfreetype), so frame-labelling filters fail
with `No such filter: 'drawtext'`. Stack frames in a known order and say the order in the log
instead.

## Ingest

**Run it from `scripts/`.** `npm run ingest-references-ios` does not resolve from the repo
root. Use `cd scripts && npx tsx ingestReferencesIOS.ts <skill> [--reextract]`.

**A clip that uploaded but failed extraction is skipped forever.**
`ingestReferencesIOS.ts:125` treats an existing `video_clips` row as "already ingested" and
archives the clip - but upload and extraction are separate steps, so a partial failure leaves
an orphaned row, no `pose_extraction`, and the clip out of the inbox. **Recovery:** move it
back from `scripts/reference-archive/<skill>/` and pass `--reextract`. The real fix is keying
that check on a `pose_extractions` row instead; not done.

**Xcode destination resolution is intermittent without a matching Simulator runtime.** Xcode
16.2 ships an iOS 18.2 SDK; with only an older runtime installed, 4 of 5 clips failed the
first pass and 2 the next. `xcodebuild -downloadPlatform iOS` (installs 18.3, several GB)
fixes it permanently.

**The Mac harness once hardcoded `DEFAULT_FPS = 24.0`.** Correct while every clip came from
Flow at 24fps; the first 30fps YouTube clip made it report 24. Landmarks were unaffected -
which is what kept it quiet - but fps feeds `frameTimestampMs`, every `unit: 's'` metric and
`fixed_offset_after`. It probes `AVAssetTrack.nominalFrameRate` now and throws rather than
defaulting.

**The mixed-view band warning is ADVISORY and fires falsely on rotating skills.**
`canonical_yaw_degrees` is a whole-clip average of the shoulder vector, and a golf swing
rotates ~350 degrees. `rory-0s-7s` reads -33.81 degrees averaged (coronal, wrong) and -98.13
at the address frame (sagittal, right). Two of golf's five clips tripped it; all five are
fine. Confirm by eye, per the warning's own text. Per-phase classification is the real fix
(#40, no issue open).

## Consumer layer

**`drillCatalog: []` used to kill Claude coaching silently.** An empty catalog built
`enum: []` in the tool schema and the API returned
`400 tools.0.custom: Invalid schema: Enum must be a non-empty array`. Every golf attempt fell
back to deterministic coaching forever, behind one `console.error`. Fixed by omitting the
property entirely (`maxItems: 0` is also rejected under `strict`). An empty catalog is
legitimate now - but this is the shape of failure to watch for: one `console.error` and a
silent downgrade.

**Nine hardcoded basketball phase arrays survived the first sweep.** `workers/`, `scripts/`,
`app/`, `api/`, `devtools/review/server.ts` each held
`const PHASES: Phase[] = ['setup','dip','release','followThrough']`, and
`devtools/review/stages.ts` named the same four phases individually - which is why grepping
for the literal array missed it. Golf's lookups were all `undefined`, so every still was
skipped and the attempt still reached `processing_status='complete'` with zero stills and no
error. All now derive the phase list from the **resolved** phases, deliberately not from
`phaseOrder` - a phase that failed to resolve has no frame to render.

**If you add a consumer that reads phases, grep for phase names individually, not just the
array literal.**

**`app/components/AttemptComparisonCard.tsx` still holds a `PHASE_LABEL` map of basketball
names**, falling back to the raw id. A new movement renders raw phase ids - unpolished, not
wrong. `PhaseDecl` has no `label` field yet.

## Verification

**`devtools/review` does not watch files.** A server left running since a previous session
serves pre-fix code. Restart it after any change or you verify the wrong build.

**Phases resolving is not the movement working.** Golf resolved phases correctly for days while
producing zero coaching (the empty `perPhaseFeedback` from `groupDiffByPhase`) and zero
stills. Only the Phase 7 live-run catches that class.

**The live-run does not prove the product path.** It uses the deprecated Python extractor and
calls the pipeline in-process - not `app/`'s on-device capture, not the
`api` -> `evaluate_jobs` -> `coachWorker` queue. Both remain unit-verified only, blocked on
the `app/` binary. Write that distinction into STATE.md rather than claiming the movement is
live.

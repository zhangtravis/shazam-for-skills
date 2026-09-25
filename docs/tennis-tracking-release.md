# Tennis and multi-person extraction release

This release contains the shared tracking work first explored with volleyball clips,
plus the phone-footage tennis corrections. It does **not** add a volleyball movement.

## Compatibility

- `PoseExtractor.extract` keeps its original four-argument native interface.
  Phone JavaScript uses that single-person method again as of September 25.
  `extractMulti` remains available in the native module and supervised tooling,
  but automatic multi-person phone analysis is deferred pending calibration.
- The original `stroke_*` strategies preserve the moving-shoulder-line calculation.
  The corrected fixed-shoulder-line calculation uses `stroke_*_v2` declarations.
  A new app can consume old production definitions; old apps reject new vocabulary
  through the existing update-required screen.
- Metric definitions change as well: tennis elbow values use a short median window,
  and forehand follow-through uses world-space height. Reference calibration must
  change with the definitions. Old attempts are historical and are not rewritten.

## Verified on September 24, 2026

Regression tests reproduce the reported native method mismatch and the production
`stroke_ready` error. Original production definitions are saved as test fixtures;
real Nadal and Federer clips retain their original phase indices on the new pipeline.
New v2 declarations fail loudly if either added signal is absent.

Hosted read-only reanalysis found **19/39** rows with changed metrics and **0/39**
with changed phase frames. The deployment gate now checks metrics as well as phases
and blocks missing/unreadable reference data. It correctly refuses the current
production calibration with this candidate code.

An in-memory rebuild using the existing `synthetic` source tags produces:

| Movement | Contributing clips | Metric | Proposed range |
|---|---:|---|---|
| Forehand | 12 | Contact elbow angle | 105.67–155.67 degrees |
| Forehand | 12 | Follow-through height | 0.973–1.373 torso lengths |
| One-handed backhand | 8 | Contact elbow angle | 115.59–159.59 degrees |
| One-handed backhand | 8 | Finish elbow angle | 146.40–178.40 degrees |

The existing tennis rows are tagged `synthetic`; this release does not relabel them.
Local preview and pre-change bands: `scripts/output/tennis-release-preview-20260924.json`
(ignored). No hosted data was changed during preparation.

Local native compilation stopped in ExpoModulesJSI before compiling the application:
the package requires Swift tools 6.2, while this Mac's Xcode 16.2 provides Swift 6.0.
Use a compatible Xcode toolchain or Expo Application Services (EAS) for the native
build. The September 25 phone correction uses the existing `extract` method and needs only a JavaScript reload.

Cloud development build **finished successfully** after retrying an interrupted upload:
[Expo build a26c933f](https://expo.dev/accounts/rgu0114s-team/projects/shazam-for-skills/builds/a26c933f-8e49-4248-8790-76cd9d06a550).
This verifies native compilation/signing; installation and a real recording on the physical iPhone still need verification.

Local checks: pipeline 484, app 353, API 86, skill registry 48, reference bands 19,
scripts 186 (excluding live row-level-security tests), coach 146, workers 21, and
Supabase client 55 tests passed. App/pipeline/scripts type checks passed; both edge
bundles built and their Deno runtime smoke checks passed. `checkState: ok`.

## September 25: forehand rejection regression

Re-extracted all 15 `test_vids/forehand` clips through the same iOS harness and full
model, once with `numPoses=1` and once with `numPoses=3`. With production v1 tennis
definitions, IMG_1021 changed from accepted to `incomplete_motion` solely due to the
extraction setting. It is accepted again using the restored phone path. This does
not establish that every rejected clip is a regression: IMG_1045 was
`ambiguous_laterality` in both runs. No acceptance threshold was loosened.

[MediaPipe's graph](https://github.com/google-ai-edge/mediapipe/blob/master/mediapipe/tasks/cc/vision/pose_landmarker/pose_landmarker_graph.cc#L285)
enables landmark smoothing only for a single pose. Multi-person extraction is a
change to the measuring instrument, even for an uncrowded clip. Its raw outputs
must not silently replace the production single-person instrument.

`app/lib/tennisExtractionRegression.test.ts` uses both actual iOS extractions saved
in `pipeline/test/fixtures/extraction-tennis-forehand-1021.json`. It reproduced the
phone-path rejection before the change and passes afterward. App 355 and pipeline
484 tests pass. The currently installed development build contains the required
native method; reload JavaScript and reselect the clip to clear in-memory extraction
checkpoints. No production deploy or additional native build is needed for this fix.

## Release sequence

1. Complete a development iPhone build and test a real forehand and a clip with a
   bystander. Check the selected body, phase still alignment, progress, and coaching.
   Test against a matching candidate backend/calibration; using today's hosted
   backend exercises legacy definitions, not the new tennis measurements.
2. Review and commit the candidate files to main, excluding local raw media. Run
   `npm test --workspace pipeline` and `npm run check-state --workspace scripts`
   before pushing. Update the session handoff with actual build/device results.
3. Coordinate reference calibration and backend deployment in one release window.
   Preserve the preview's pre-change bands and the backup emitted by reanalysis.
   From the repository root, with the intended production credentials in scripts/.env:

   ```sh
   npm run reanalyze-references --workspace scripts -- --apply --skill tennis-forehand
   npm run reanalyze-references --workspace scripts -- --apply --skill tennis-backhand-one-handed
   npm run rebuild-band --workspace scripts -- tennis-forehand
   npm run rebuild-band --workspace scripts -- tennis-backhand-one-handed
   npm run verify-reference-phases --workspace scripts -- --fail-on-drift
   npm run verify-reference-stills --workspace scripts
   npm run deploy-hosted --workspace scripts -- --apply
   ```

   Deployment uses **pushed origin/main**, not dirty local files. Do not exempt tennis
   from drift checks. Calibration and function deployment are separate operations;
   avoid accepting tennis attempts between them. No phase indices changed in the
   preview, so still regeneration is unnecessary unless the live verification differs.
   No schema migration is needed; do not run a blanket database push.
4. Confirm hosted acceptance, including a real new tennis attempt, before releasing
   the production app. From `app/`:

   ```sh
   npx eas-cli build --profile production --platform ios
   ```

   Submit that verified build to TestFlight through the existing release process.
   Existing tennis clients will need the new app once v2 definitions are served.

If calibration or deployment fails, do not leave old code serving new bands: restore
both backed-up bands and reference analysis, and restore the previous function source.
The reanalysis backup intentionally excludes landmarks because they are never changed.

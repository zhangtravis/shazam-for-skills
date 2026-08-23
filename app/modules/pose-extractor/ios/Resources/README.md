# The model is committed here, on purpose

`pose_landmarker_full.task` is checked into git in this one directory - unlike every other copy
of this file in the repo (`scripts/models/`, `mac-reference-harness/Resources/`), which stay
gitignored, and unlike this module's own earlier approach (an EAS Build lifecycle hook that
fetched it just-in-time - removed, see below).

**Why:** this is the one copy that has to survive an opaque remote build (EAS Build), not just a
local one. A lifecycle-hook-based fix was tried first and failed in a real build: EAS Build's
docs don't fully specify which `package.json` a monorepo's hook scripts are read from (confirmed
via Expo's own unanswered GitHub issues on exactly this question), and the hook silently never
ran. Committing the file removes that entire category of risk - whatever EAS checks out from git
already has it, independent of hook timing, monorepo path resolution, or network access during
the build.

If you ever need to update the model release, replace this file directly (same source
`scripts/fetchModel.ts` downloads from - see that file for the URL) and commit the new version -
don't reintroduce a fetch-at-build-time step for this specific path.

A different model release than what `scripts/fetchModel.ts`/`mac-reference-harness` use would
confound "the iOS binding measures differently" with "the iOS app is running a different model" -
see `PoseExtractionHarness.swift`'s own doc comment. Keep this file identical to the others.

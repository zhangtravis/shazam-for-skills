# Comparison-first results implementation plan

**Goal:** implement the approved real-footage comparison and pose-toggle design in the Expo app.
**Spec:** `brainstorm.md` and the approved `real-footage-browser.html` preview in this directory.
**Architecture:** retain the existing attempt card and coaching pipeline, replacing its default
replay hero with a paired still comparison. Render each person's own pose over clean images;
legacy annotated images remain available as a clearly labelled fallback. Keep data access in
the existing application programming interface (API) and SupabaseStore methods.
**Stack:** React Native, Expo Image, existing pure pose geometry, Fastify, Vitest, Playwright.

## Constraints

- Work only in `codex/results-ui-brainstorm`; no merge or deployment in this session.
- Preserve legacy media, paths, coaching, and endpoints. New clean images use a separate path.
- Use actual phase feedback and priorityJoint; no fixed elbow correction, sample copy or scores.
- No new native dependency, database migration, or full landmark-track download.
- Missing phase images, landmarks, side, or confidence must not invent a pose or a verdict.

## Steps

- [x] Baseline: install local workspace dependencies and run pipeline/app tests.
- [x] Clean media: add `cleanFramePath` in supabase-client; optional clean upload URLs in attempt routes;
  upload raw phase stills in the capture and persisted retry flows. Cache clean reference JPEGs
  before drawing the existing annotation. Test paths, signing, upload failures and retry.
- [x] Comparison data: opt-in frame responses supply clean signed URLs and per-joint visibility
  alongside existing x/y pairs. Keep legacy responses intact; never cache signed URLs server-side.
  Test partial/missing clean media, visibility, and ownership behavior.
- [x] Overlay geometry: project each pose using `bodyFrame` / `ghostLayout`; use existing topology
  and joint mapping. Filter low-confidence joints, omit face/fingers, highlight connections incident
  to the coach-selected joint. Test real frame projection, unknown side, absent landmarks, and edges.
- [x] UI: build `ComparisonHero`, `ComparisonStill`, and `PoseSkeleton`; retain phase selection,
  matched crop, overlay switch and enlargement. Show concise actual cue or truthful status.
  Scope circles to flawed, measured phases. Legacy baked-in images never claim overlays can hide.
  Tests cover polling, phase changes, selection preservation, clean/flagged/pending/unmeasured states,
  mixed clean/legacy images, and image failures.
- [x] Integrate card and selected-phase details; keep optional existing replay for local clips.
  Remove repeated phase grid from the primary breakdown, keeping drills and deeper explanations.
- [x] Run app/API/storage/script suites appropriate to changes, TypeScript, pipeline gate, state gate.
  Inspect the actual Expo page with real media through a local fixture API at phone widths.
- [x] Update README, STATE and SESSION-NOTES; record checks and device/deployment limitations.


## Verification and rollout

- App: `SWIFT_MODULECACHE_PATH=/private/tmp/results-swift-cache CLANG_MODULE_CACHE_PATH=/private/tmp/results-clang-cache npm test --workspace app` → 351 passed, including Swift checks.
- `npm test --workspace api` → 86; `npm test --workspace pipeline` → 441;
  `npm test --workspace supabase-client` → 55.
- `npm test --workspace scripts -- renderAnnotatedFrame renderKeyFrameStills referenceStills verifyReferenceStills storageInventory` → 35 passed.
- `npx tsc --noEmit -p <workspace>/tsconfig.json` → clean for app, api and scripts.
- `node --test docs/design/results-ui/app-preview.test.cjs` → 1 browser scenario passed:
  real media in Expo, toggle, enlargement, selected details, 320/390/768/1280px layouts,
  no uncaught browser errors. Coaching in this fixture is synthetic, clearly marked in code.
  Screenshots: `app-phone.png`, `app-enlarged.png`, `app-320.png`, `app-768.png`, `app-1280.png`.
- `npm run check-state --workspace scripts` is the final handoff gate.

Before production use, deploy the compatible API and re-render reference companions with
`npm run render-frames --workspace scripts -- <skill>`, then ship/reload the app changes.
This session does not perform deployment or cloud rendering. Old attempt images keep their
embedded pose unless their original pending local inputs are still available for retry.
New attempts upload clean images before annotation. Storage retention recognizes both
clean and annotated paths. A physical iOS capture/upload/replay check remains necessary;
browser fixtures and mocked capture tests do not prove native playback or live storage.

## Production rollout — 2026-09-21

User subsequently requested stopping local runs and deploying this worktree's backend.
Source commits: `f2911b4`, then deletion fix `00871f6`. API v22 and coach-worker v21
are ACTIVE on `oshmuikxslystkvdomff`. No schema/config/secrets changes were needed.
Deployed the committed isolated checkout directly with `supabase functions deploy api
coach-worker --project-ref oshmuikxslystkvdomff --use-api`; the standard deploy-hosted
wrapper targets origin/main and would not include the requested worktree changes.
Compared backend source to current main before deployment; no newer backend fixes were lost.
Downloaded previous API v20 / worker v19 to
`/private/tmp/shazam-production-backup-20260921` before publishing.

Generated only clean companions for the four actual display references (16 JPEGs), using
stored/reviewed frame indices and the original local videos; annotated images were preserved.
Stored phase gate: 0/39 drift. Existing reference still gate: all four skills 4/4.
Pipeline 441, API 86, worker 21, coach 146, storage 55, registry 45 tests passed;
scripts 171 passed / 3 skipped (live row-level-security suite excluded); Deno checks passed.
The live acceptance run reproduced a missing clean-file deletion path; fixed with a failing
then passing storage unit test, removed exactly its four orphaned test files, and redeployed.
Final hosted acceptance and storage checks are recorded in the newest SESSION-NOTES entry.

The app still requires the worktree UI through Expo. Historical coaching is not regenerated.
Main remains unchanged; integrate the backend commits before the next main-based deployment.

## Integration — 2026-09-22

Travis approved the UI and requested merging into main. Prepared a fast-forward integration
in a separate clean worktree to preserve unrelated staged/unstaged work in the main checkout.
This supersedes the main-not-merged rollout status above. No new deployment or app release
is part of the merge. The original results worktree remains available for local testing.

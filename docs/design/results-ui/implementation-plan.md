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

# STATE — read this first

**Last updated:** 2026-09-14, attempt-validity gate now catches sideways/upside-down clips.
Full detail: `SESSION-NOTES.md`'s newest entry.

## Works today

- **Reference (COACH) stills render again for basketball and golf.** The `.png` → `.jpg` switch in `renderedFramePath` orphaned every pre-existing reference still; re-rendered with `render-frames`. `npm run verify-reference-stills --workspace scripts` → OK 4/4 for basketball, golf, tennis-forehand (backhand SKIP, no clip). **NOT verified:** on a phone/results card - check was the same sign-the-path call `api/src/media.ts` makes.
- **basketball's `referenceView` was backwards** (fixed coronal→sagittal, live data confirms); golf's band is genuinely mixed-view instead (`#40` re-scoped). `labelFor()` no longer embeds the ingestion day (#47 — was silently double-counting re-ingested clips). Detail: SESSION-NOTES.md.
- **A phase can no longer collapse onto its own anchor** (`REVERSAL_TOLERANCE_FRAMES = 1`) - moved 7 of 16 real reference clips, resolving 3 live collapses. Why 1: `docs/PIPELINE.md` §6.2.
- **Reference data re-analysed, both bands rebuilt (applied to production).** `verify-reference-phases` → **0/16 drift** (was 10/16); landmarks untouched, pre-change values backed up in `scripts/output/`. Golf's band is **byte-identical**.
- **⚠ basketball's band comes from 2 clips, `confidence=low` on every metric (#45).** Below ADR 0011's floor of 5. **Accepted for the MVP**: at n<3 widths fall back to hand-authored `tolerance` (deliberate); fix is more *curated* clips, not more clips.
- **Per-phase coaching on the results card**: severity chip (from the diff, never the model), headline, up to three beats, grounded in per-metric `whyItMatters`; flaw callout mirrored onto the reference still (`docs/PIPELINE.md` §11). Proven on a real iPhone against local `api` + `coach-worker`; not hosted, not seen in a browser.
- **Hosted `api`/`coach-worker` redeployed with current `main`** (was 34 commits stale - the likely cause of some "Not detected" phases, server disagreeing with a fresh phone on a hard clip). `hostedAcceptance.ts` → **11/11** post-deploy incl. a real Claude call. `docs/DEPLOYMENT.md`. **NOT verified:** browser check; coach-call latency; hosted load.
- **Attempt overlay stills are JPEG, not PNG** (5-10x smaller, no visible loss) - **needs a new EAS build**, JS reload won't do it. Flaw-callout circle dims on a low-confidence landmark; degree metrics show only a verdict; session-history toggle is cached; palette warmed off blue-and-white onto warm neutrals + burnt-orange (`app/theme.ts`); analyzing bar is one determinate Swift-driven bar now, not a loop - all pure JS except the bar, live on next reload/EAS build respectively. **Queue access needs no dashboard toggle** (ADR 0019); `guard-config-push.sh` blocks a blind push.
- **Tests:** pipeline 295 · app 188 · scripts 122 (excl. `rlsIsolation`) · api 55 · coach 68 · skill-registry 39 · supabase-client 45 · workers 20 · reference-bands 18.
- **Suggested-drills section + refined coach voice.** New nullable `CoachOutput.drillRationale` (absent-safe on old rows) grounds why these drills, now under a "Suggested drills" heading. System prompt gained a Voice section (no hedge/filler, length matches severity, corrections as a feeling not geometry) - drill selection itself was already wired; the gap was voice.
- **Uploads no longer need the screen held open**: retries + checkpointed-by-URI resume; Sessions reachable mid-upload. **Not** true OS backgrounding (needs `UIBackgroundModes` + EAS rebuild) - pure JS, unverified on device.
- **tennis-backhand-one-handed (#22) has a real band now** (3 clips) - both tennis `referenceView`s were backwards (`#48`), now fixed. Not frame-perfect yet.
- **App keeps phone-side extraction and both overlay passes**; web reviewed to 320px; old render worker deleted, **pending-still recovery remains**.
- **tennis-forehand (#22) real, proven end to end** (5 clips real-iOS-ingested, live Claude coaching). Back-view footage confirmed safe for single-arm skills; **`dominant_limb` laterality can pick the wrong arm on a two-handed grip** (`#49` - not live, no shipped skill is bilateral).
- **Privacy policy + real delete-my-data, verified live** (`docs/PRIVACY.md`) - no in-app button yet.
- **A live attempt whose clip is sideways or upside down is now rejected before scoring**, not silently measured as upright (`checkAttemptValidity` in `pipeline/src/validity.ts` - `MIN_BODY_ASPECT_RATIO` for sideways, `isUprightFrame` majority-vote for upside-down). Reachable from a library-picked video re-encoded outside the app, not just a live capture (`app/app/index.tsx` uses `ImagePicker`). Thresholds set from 28+ real clips across all 3 skills plus the one confirmed-real rotated fixture (`real-clip-free-throw-woman-left`) - zero false positives measured. **`#41` (basketball setup≈dip on a real clip) investigated further**: the structural collapse is gone (an earlier, unrelated fix), but the WRONG FRAME persists in a new form - confirmed on video, and a naive distance-bound fix (golf's own `top` fix, ported) demonstrably breaks an already-accepted clip (`right3`) - documented on the issue, not fixed.
- **Golf's `address`/`top` phase detection fixed for real organic phone footage** (`initial_plateau`'s `minLengthFrames`/`lagFrames`/`maxFallbackFraction`, `global_extremum_after`'s `maxFrameFraction` - all in `pipeline/src/strategies.ts`, zero regression on curated fixtures). `maxFallbackFraction` added after a follow-up **multi-skill visual quality audit (14 real clips across all 4 skills, `scripts/quality-audit/`, gitignored)** caught the fallback still picking a smoothing artifact deep in 3 of 12 golf clips instead of the true early address. Same audit **confirmed basketball's dip/setup mid-dribble collapse is already-documented real-motion variance, not a bug** (`docs/PIPELINE.md` §6.4) and **found tennis-backhand-one-handed's `ready` phase can collapse onto a walking frame** (`#51` - no scoring impact, no metric reads `ready`, not yet fixed - too few real clips to tune against safely). **`impact`/`finish` still collapse on most real golf clips** - harder, unsolved (fast downswing vs. slow backswing need different windows). **Left-handed golfers still unsupported** (`#50`).

- **Removed stray root-level `app.json`/`eas.json`** (accidentally committed in `f7f4229`, 2026-08-30) that broke `npx expo start` when run from the repo root: root has no `main` override, so Expo fell back to the generic non-router `AppEntry.js`, which imports a root `App.js` that never existed - `Unable to resolve "../../App"`. Real config (`app/app.config.js`, `app/eas.json`, same EAS projectId) untouched. **Always run `expo start`/`eas build` from `app/`, never the repo root.**
- **Supabase egress fix deployed 2026-09-14** (`1a766e0`: migration applied, `api`/`coach-worker` redeployed from a clean worktree). Stills now cache by path + version instead of re-downloading on every poll/history load; no read returns full landmark rows it doesn't use. `hostedAcceptance.ts` → 15/16, incl. new checks: still versions stable across re-signing, reference-frames 5,415 bytes. App side needs only a JS reload. SESSION-NOTES.md.

## Not built yet

Apple/Google sign-in · account recovery/linking · real Realtime push · Android pose extractor · tennis serve · stance_handedness laterality · skill-selection memory.

## In flight

- **finishHold deferred** from golf's metrics (no ground truth for dropMargin); **GPU delegate unresolved** — CPU parity proven, Simulator GPU crashes.

## Blocked / needs a human

- **Hosted coaching falls back: the Claude call takes ~45s, the worker's timeout is 45s** (`workers/src/evaluateJob.ts` `timeoutMs: 45_000`). Measured locally 2026-09-14: 44.7s and 44.8s at `1a766e0`, and a timeout at 45.0s with Sep 12's coach code, so it's provider/thinking latency, not a code regression. `hostedAcceptance.ts` fails `coaching came from the real provider`. Fix needs a decision: raise the timeout inside `EVALUATE_DEADLINE_MS` (90s) or cap thinking.
- **Three device checks remain (#8):** camera path, SecureStore cold start, overlay appearance - proven run was a library pick. Rebuild on EAS, never locally; builds **committed** code. EAS Apple auth was 403ing on a stale cached login - cleared, `eas-cli` → 24.3.0, unblocked. `app/.env`'s `EXPO_PUBLIC_API_URL`: use the hosted URL, not a laptop LAN IP (goes stale).
- **`expo start --web` cannot reach the hosted API**: `API_ALLOWED_ORIGINS` is empty, so the browser gets no `access-control-allow-origin`. Phones unaffected; RN doesn't enforce CORS.
- **Hosted load is unmeasured** (`hostedAcceptance.ts` proves correctness, not load; `supabase functions logs` doesn't exist in CLI 2.111.0, use the dashboard). **Before sharing a TestFlight link widely:** set an Anthropic spend limit + check Supabase's anonymous sign-in rate limit (`docs/PRIVACY.md`).
- **Two reference clips are laterality coin flips (#9):** `woman-right` (0.2% margin — it re-analysed from `right` to `left`; `laterality-ground-truth.json` says `right`) and `cfa35e` (1.1%). Both now excluded from the band, which is why basketball dropped to 2 clips.
- **scripts/harvest-inbox clips UNREVIEWED**; **golf's live band is mixed-view, unactioned (#40)**; live `rlsIsolation.test.ts` unrun; `verifyRotationHandling.ts` has pre-existing typecheck errors; Google OAuth unavailable. **#39 closed**, **#46** open (reference-curation tooling gaps).

## Process

Work lands on main directly (ADR 0008). CI disabled. Required gates: `npm test --workspace pipeline`; `npm run check-state --workspace scripts`.
Handoff: `SESSION-NOTES.md`. Architecture and deployment: `docs/`.

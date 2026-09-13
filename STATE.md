# STATE — read this first

**Last updated:** 2026-09-12, tennis-backhand-one-handed has a real band; both tennis skills' referenceView fixed.
Full detail: `SESSION-NOTES.md`'s newest entry.

## Works today

- **Reference (COACH) stills render again for basketball and golf.** The `.png` → `.jpg` switch in `renderedFramePath` orphaned every pre-existing reference still; re-rendered with `render-frames`. `npm run verify-reference-stills --workspace scripts` → OK 4/4 for basketball, golf, tennis-forehand (backhand SKIP, no clip). **NOT verified:** on a phone/results card - check was the same sign-the-path call `api/src/media.ts` makes.
- **basketball's `referenceView` was backwards** (fixed coronal→sagittal, live data confirms); golf's band is genuinely mixed-view instead (`#40` re-scoped). `labelFor()` no longer embeds the ingestion day (#47 — was silently double-counting re-ingested clips). Detail: SESSION-NOTES.md.
- **A phase can no longer collapse onto its own anchor** (`REVERSAL_TOLERANCE_FRAMES = 1` in
  `pipeline/src/strategies.ts`) - moved 7 of 16 real reference clips, resolving 3 live collapses.
  Why 1: `docs/PIPELINE.md` §6.2.
- **Reference data re-analysed, both bands rebuilt (applied to production).**
  `verify-reference-phases` → **0/16 drift** (was 10/16); landmarks untouched, pre-change values
  backed up in `scripts/output/`. Golf's band is **byte-identical**.
- **⚠ basketball's band comes from 2 clips, `confidence=low` on every metric (#45).** Below ADR
  0011's floor of 5. **Accepted for the MVP**: at n<3 widths fall back to hand-authored
  `tolerance` (deliberate); fix is more *curated* clips, not more clips.
- **Per-phase coaching on the results card**: severity chip (computed from the diff, never
  trusted from the model), headline, up to three beats, grounded in per-metric `whyItMatters`
  (`content/skills/*.json`, required by `validateSkill`); flaw callout mirrored onto the
  reference still via `GET /v1/skills/:id/reference-frames`, client-side (`docs/PIPELINE.md` §11).
  Proven on a real iPhone against a **local** `api` + `coach-worker` and the production database;
  not hosted, not seen in a browser.
- **Hosted `api`/`coach-worker` redeployed with current `main`** - was 34 commits stale, the
  likely cause of some attempts showing "Not detected" phases (server re-derives phases
  independently and never trusts the client; a stale server can disagree with a fresh phone on a
  hard clip). `hostedAcceptance.ts` → **11/11** post-deploy incl. a real Claude call. Migrations
  re-applied (idempotent no-op, already current). `docs/DEPLOYMENT.md`. **NOT verified:** browser
  check; coach-call latency (ADR 0012's 13-15s unconfirmed); hosted load.
- **Attempt overlay stills are JPEG, not PNG** (5-10x smaller, no visible loss) - **needs a new EAS
  build**, JS reload won't do it. Flaw-callout circle dims on a low-confidence landmark; degree
  metrics show only a verdict; session-history toggle is cached; palette warmed off blue-and-white
  onto warm neutrals + burnt-orange (`app/theme.ts`) - all four pure JS, live on next reload.
- **Queue access needs no dashboard toggle** ([ADR 0019](docs/decisions/0019-queue-access-without-postgrest-schema-exposure.md)); `.claude/hooks/guard-config-push.sh` refuses a blind `supabase config push`.
- **Offline verification passes** (`docs/DEPLOYMENT.md`): Deno bundle check plus `verifyHostingDatabase.mjs` in disposable Postgres.
- **Analyzing bar: one determinate bar from real Swift `onExtractProgress`**, not a loop. Tests pass, harness builds; **needs new EAS build**, unseen on device. SESSION-NOTES.md.
- **Tests:** pipeline 283 · app 187 · scripts 122 (excl. `rlsIsolation`) · api 52 · coach 58 · skill-registry 39 · supabase-client 35 · workers 20 · reference-bands 14.
- **Uploads no longer need the screen held open.** `app/lib/api.ts`/`upload.ts` retry a timeout/5xx/network failure twice before failing; `index.tsx` checkpoints extraction/attempt-creation/still-uploads by video URI so a retry resumes instead of redoing work; Sessions/skill-picker reachable mid-upload. **Not** true OS backgrounding (needs `UIBackgroundModes` + EAS rebuild + device test) - pure JS, unverified on device. SESSION-NOTES.md.
- **tennis-backhand-one-handed (#22) has a real band now** (3 clips, `wristSpeed` fixes contact - `armExtension` landed on the held finish). Both tennis skills' `referenceView` was also backwards (declared sagittal, real clips are coronal, `#48`) - fixed, instructions rewritten to match. Contact framing is a real improvement, not frame-perfect - SESSION-NOTES.md.
- **App keeps phone-side extraction and both overlay passes**; web reviewed to 320px; old render
  worker deleted, **pending-still recovery remains**.
- **tennis-forehand (#22) real, proven end to end** (5 clips real-iOS-ingested, live Claude coaching, basketball regression clean).
- **Privacy policy + real delete-my-data, verified live** (`docs/PRIVACY.md`). Redeployed hosted `api`/`coach-worker`; `hostedAcceptance.ts` → **14/14** incl. deleting a real attempt and confirming it's gone. No in-app button yet (fine for TestFlight, not App Store). SESSION-NOTES.md.

## Not built yet

Apple/Google sign-in · account recovery/linking · real Realtime push · Android pose extractor · tennis serve · stance_handedness laterality · skill-selection memory.

## In flight

- **finishHold deferred** from golf's metrics (no ground truth for dropMargin); **GPU delegate
  unresolved** — CPU parity proven, Simulator GPU crashes.

## Blocked / needs a human

- **Three device checks remain (#8):** camera path, SecureStore cold start, overlay appearance -
  proven run was a library pick. Rebuild on EAS, never locally; builds **committed** code. EAS
  Apple auth was 403ing on a stale cached login - cleared, `eas-cli` → 24.3.0, unblocked.
  `app/.env`'s `EXPO_PUBLIC_API_URL`: use the hosted URL, not a laptop LAN IP (goes stale).
- **`expo start --web` cannot reach the hosted API**: `API_ALLOWED_ORIGINS` is empty, so the browser gets no `access-control-allow-origin`. Phones unaffected; RN doesn't enforce CORS.
- **Hosted load is unmeasured** (`hostedAcceptance.ts` proves correctness, not load; `supabase functions logs` doesn't exist in CLI 2.111.0, use the dashboard). **Before sharing a TestFlight link widely:** set an Anthropic spend limit + check Supabase's anonymous sign-in rate limit (`docs/PRIVACY.md`).
- **Two reference clips are laterality coin flips (#9):** `woman-right` (0.2% margin — it
  re-analysed from `right` to `left`; `laterality-ground-truth.json` says `right`) and `cfa35e`
  (1.1%). Both now excluded from the band, which is why basketball dropped to 2 clips.
- **scripts/harvest-inbox clips UNREVIEWED**; **golf's live band is mixed-view, unactioned (#40)**; live `rlsIsolation.test.ts` unrun; `verifyRotationHandling.ts` has pre-existing typecheck errors; Google OAuth unavailable. **#41 also corrupts `kneeBend`**, not fixed. **#39 closed**, **#46** open.

## Process

Work lands on main directly (ADR 0008). CI disabled. Required gates: `npm test --workspace pipeline`; `npm run check-state --workspace scripts`.
Handoff: `SESSION-NOTES.md`. Architecture and deployment: `docs/`.

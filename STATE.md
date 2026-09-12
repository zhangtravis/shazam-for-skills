# STATE — read this first

**Last updated:** 2026-09-11, real device testing unblocked (EAS auth + a real perf bug fixed).
Full detail: `SESSION-NOTES.md`'s newest entry.

## Works today

- **basketball's `referenceView` was backwards** (fixed coronal→sagittal, live data confirms); golf's band is genuinely mixed-view instead (`#40` re-scoped). `labelFor()` no longer embeds the ingestion day (#47 — was silently double-counting re-ingested clips). Detail: SESSION-NOTES.md.
- **A phase can no longer collapse onto its own anchor.** Both anchor-relative walks in
  `pipeline/src/strategies.ts` tolerate one non-improving step before a reversal counts
  (`REVERSAL_TOLERANCE_FRAMES = 1`). `npm test --workspace pipeline` → **256 passed** (4 new
  "anchor collapse" cases). Nothing moves on the 11 fixtures — but fixtures aren't the reference
  extractions: it moved **7 of the 16 real reference clips**, resolving 3 live collapses incl.
  `woman-left3`, where dip AND setup both sat one frame from release. Why 1: `docs/PIPELINE.md` §6.2.
- **Reference data re-analysed, both bands rebuilt (applied to production).**
  `npm run verify-reference-phases --workspace scripts` → **0/16 drift** (was 10/16). 10 rows
  rewritten via `reanalyze-references -- --apply`; landmarks untouched; pre-change values in
  `scripts/output/reanalyze-backup-2026-09-12T03-29-37-007Z.json`. Golf's band is **byte-identical**.
- **⚠ basketball's band comes from 2 clips, `confidence=low` on every metric (#45).** Below ADR
  0011's floor of 5 — "a smoke-test artifact, NOT a reference". **Accepted for the MVP**: at n<3
  the widths fall back to hand-authored `tolerance` (`diff.ts:53`) so they are deliberate;
  pooling the 8 `source=null` clips would only widen the band and make it under-flag; nothing
  reads `confidence`. Fix is more *curated* clips, not more clips.
- **Per-phase coaching on the results card**: severity chip (computed from the diff, never
  trusted from the model), headline, up to three beats, grounded in per-metric `whyItMatters`
  (`content/skills/*.json`, required by `validateSkill`); flaw callout mirrored onto the
  reference still via `GET /v1/skills/:id/reference-frames`, client-side (`docs/PIPELINE.md` §11).
  Proven on a real iPhone against a **local** `api` + `coach-worker` and the production database;
  not hosted, not seen in a browser.
- **NOT deployed**: hosted `api`/`coach-worker` may run pre-branch code - not verified this
  session. **NOT verified:** browser check; coach-call latency (ADR 0012's 13-15s unconfirmed).
- **Attempt overlay stills are JPEG now, not PNG** - opaque composites, no transparency, PNG was
  5-10x the bytes for nothing. **Needs a new EAS build** (native Swift) - JS reload won't do it.
- **The hosted backend is live** on `oshmuikxslystkvdomff`: `api` + `coach-worker`, migrations
  through `20260911034212`, `coach-worker-recovery` cron on — pre-branch code. `docs/DEPLOYMENT.md`.
- `npm run hosted-acceptance --workspace scripts` → **11/11** (pre-branch): health, 401s, session isolation, a fixture completing with `source: claude`, extraction reuse.
- **Queue access needs no dashboard toggle** ([ADR 0019](docs/decisions/0019-queue-access-without-postgrest-schema-exposure.md)); `.claude/hooks/guard-config-push.sh` refuses a blind `supabase config push`.
- **Offline verification passes** (`docs/DEPLOYMENT.md`): Deno bundle check plus `verifyHostingDatabase.mjs` in disposable Postgres.
- **Tests:** pipeline 270 · app 165 · scripts 106 (excl. `rlsIsolation`) · api 52 · coach 58 ·
  skill-registry 39 · supabase-client 35 · workers 20 · reference-bands 14.
- **App keeps phone-side extraction and both overlay passes**; web reviewed to 320px; old render
  worker deleted, **pending-still recovery remains**.
- **tennis-forehand (#22) real, proven end to end** (5 clips real-iOS-ingested, live Claude coaching, basketball regression clean) — **backhand's `contact` phase doesn't work yet.** SESSION-NOTES.md.

## Not built yet

Apple/Google sign-in · account recovery/linking · real Realtime push · Android pose extractor · tennis backhand/serve · stance_handedness laterality · skill-selection memory.

## In flight

- **finishHold deferred** from golf's metrics (no ground truth for dropMargin); **GPU delegate
  unresolved** — CPU parity proven, Simulator GPU crashes.

## Blocked / needs a human

- **Three device checks remain (#8):** camera path, SecureStore cold start, overlay appearance -
  proven run was a library pick. Rebuild on EAS, never locally; builds **committed** code. EAS
  Apple auth was 403ing on a stale cached login - cleared, `eas-cli` → 24.3.0, unblocked.
  `app/.env`'s `EXPO_PUBLIC_API_URL`: use the hosted URL, not a laptop LAN IP (goes stale).
- **`expo start --web` cannot reach the hosted API**: `API_ALLOWED_ORIGINS` is empty, so the browser gets no `access-control-allow-origin`. Phones unaffected; RN doesn't enforce CORS.
- **Hosted load is unmeasured** — no 20s clip run on hosted Edge Runtime. `supabase functions
  logs` doesn't exist in CLI 2.111.0; use the dashboard.
- **Two reference clips are laterality coin flips (#9):** `woman-right` (0.2% margin — it
  re-analysed from `right` to `left`; `laterality-ground-truth.json` says `right`) and `cfa35e`
  (1.1%). Both now excluded from the band, which is why basketball dropped to 2 clips.
- **scripts/harvest-inbox clips UNREVIEWED**; **golf's live band is mixed-view, unactioned (#40)**; live `rlsIsolation.test.ts` unrun; `verifyRotationHandling.ts` has pre-existing typecheck errors; Google OAuth unavailable. **#41 also corrupts `kneeBend`**, not fixed. **#39 closed**, **#46** open.

## Process

Work lands on main directly (ADR 0008). CI disabled. Required gates: `npm test --workspace pipeline`; `npm run check-state --workspace scripts`.
Handoff: `SESSION-NOTES.md`. Architecture and deployment: `docs/`.

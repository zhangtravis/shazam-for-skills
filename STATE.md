# STATE — read this first

**Last updated:** 2026-09-11, per-phase coaching (branch `per-phase-coaching`,
`439f976..27739d7` on `main`'s `7c83428`). Full detail: `SESSION-NOTES.md`'s newest entry.

## Works today

- **Per-phase coaching on the results card**: a severity chip (computed from the diff, never
  trusted from the model), headline, and up to three beats (WHAT HAPPENED / WHY IT MATTERS /
  WHAT TO FEEL), grounded in per-metric `whyItMatters` (`content/skills/*.json`, required by
  `validateSkill`). Flaw callout coloured by severity, mirrored onto the reference still via a
  new `GET /v1/skills/:id/reference-frames` route drawn client-side, not a second render pass
  (`docs/PIPELINE.md` §11). Stills stack on phone widths — seen on the device run below, not
  verified in a browser at specific widths. Design:
  `docs/superpowers/specs/2026-09-10-per-phase-coaching-design.md`.
  `npm test --workspace {pipeline,app,coach,api,workers,skill-registry}` (shorthand for six
  separate runs) → 252/165/58/51/20/39 passed respectively; `npx tsc --noEmit` clean in `app/`
  and `api/`. Travis ran it end to end on a real iPhone — local `api`+`coach-worker` on the LAN,
  production database — and the new card rendered; strongest evidence here, but against a
  **local** backend, not hosted.
- **NOT deployed**: `origin/main` is `7c83428`; hosted `api`/`coach-worker` still run pre-branch
  code. **NOT verified, don't assume it:** the Task 12 browser check (stacked stills at
  390/1200px — blocked by empty `API_ALLOWED_ORIGINS`); coach-call latency after this change
  (ADR 0012's 13-15s baseline unconfirmed); a re-run of hosted acceptance against this branch.
- **A real iPhone completed an attempt on the hosted backend** (2026-09-11, pre-branch): EAS
  build `dda4a325`, attempt `5db23577` → `complete`, `coachOutput.source = claude`.
- **The hosted backend is live** on `oshmuikxslystkvdomff`: functions `api` + `coach-worker`,
  migrations through `20260911034212`, `coach-worker-recovery` cron enabled — running
  pre-branch code. Procedure: `docs/DEPLOYMENT.md`.
- `npm run hosted-acceptance --workspace scripts` → **11/11** (pre-branch): health, 401s,
  anonymous-session isolation, a fixture completing with `source: claude`, extraction reuse.
- **Queue access no longer needs the Queues dashboard toggle** ([ADR 0019](docs/decisions/0019-queue-access-without-postgrest-schema-exposure.md));
  `.claude/hooks/guard-config-push.sh` refuses a blind `supabase config push`.
- **Offline verification passes** (`docs/DEPLOYMENT.md`): the Deno bundle check plus
  `verifyHostingDatabase.mjs` in disposable Postgres.
- **Tests:** pipeline 252 · app 165 · scripts 106 (excl. `rlsIsolation`) · api 51 · coach 58 ·
  skill-registry 39 · supabase-client 35 · workers 20.
- **The app keeps phone-side extraction and both overlay passes**; web reviewed to 320px; old
  render worker deleted, **pending-still recovery remains**. Reference stills rendered
  (basketball 11/44, golf 5/20, **exit 0**). The server recomputes analysis and never trusts
  client-computed diffs.

## Not built yet

Apple/Google sign-in · account recovery/linking · real Realtime push (app polls) ·
Android pose extractor (stub) · tennis content · stance_handedness laterality ·
remembering skill selection across screens.

## In flight

- **Tennis is next (#22)** — 20 stroke clips in `scripts/harvest-clips/` are UNREVIEWED.
- **finishHold deferred** from golf's metrics (no ground truth for dropMargin); **GPU delegate unresolved** — CPU parity proven, Simulator GPU crashes.

## Blocked / needs a human

- **Three device checks remain (#8):** camera path (recording, 20s cap, flip, framing guide),
  SecureStore across a cold start, overlay appearance — the proven run was a library pick.
  Rebuild on EAS, never locally (Swift 6.2 vs Xcode 16.2 blocks a local build); EAS builds
  **committed** code. A dev client reads `extra` from the Metro manifest, so `app/.env` picks
  the API at `expo start --dev-client` time, no rebuild.
- **`expo start --web` cannot reach the hosted API**: `API_ALLOWED_ORIGINS` is empty, so the browser gets no `access-control-allow-origin`. Phones unaffected; RN doesn't enforce CORS.
- **Hosted load is unmeasured** — no 20s clip run on hosted Edge Runtime. `supabase functions logs` doesn't exist in CLI 2.111.0; use the dashboard.
- **scripts/harvest-inbox clips UNREVIEWED**; **camera angle computed, stored, ignored (#40)** —
  advisory only; live `rlsIsolation.test.ts` still unrun (acceptance proves isolation at the API
  only); scripts typecheck has pre-existing errors in `verifyRotationHandling.ts`; Google OAuth
  unavailable.

## Process

Work lands on main directly (ADR 0008). CI disabled. Required gates: `npm test --workspace pipeline`; `npm run check-state --workspace scripts`.
Handoff: `SESSION-NOTES.md`. Architecture and deployment: `docs/`.

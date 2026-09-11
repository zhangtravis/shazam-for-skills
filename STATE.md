# STATE — read this first

**Last updated:** 2026-09-10 unified camera/preview flow (Travis agent); hosted device evidence below retained.

## Works today

- **Unified camera/preview/processing:** browser preview inspected; native checks pending.
  `npm test --workspace app` → 144 passed; `npx tsc --noEmit -p app/tsconfig.json` → exit 0; `npm test --workspace pipeline` → 244 passed.

- **A real iPhone completed an attempt on the hosted backend** (2026-09-11): EAS
  `development` build `dda4a325` (commit `131d9af`), library-picked golf clip,
  attempt `5db23577` → `complete`, owned by an anonymous account, one
  `ios_ondevice` extraction, `coachOutput.source = claude`.
- **The hosted backend is live** on `oshmuikxslystkvdomff`: functions `api` +
  `coach-worker`, hosting migrations `20260910164840`/`20260911010602`/
  `20260911034212` (`0011` deliberately unapplied), function secrets, Vault
  `coach_worker_url` + `coach_worker_secret`, `coach-worker-recovery` cron
  **enabled** and succeeding every 10s — `pg_cron` alone drove a stranded job to
  completion, proving scheduled recovery. Procedure: `docs/DEPLOYMENT.md`.
- `npm run hosted-acceptance --workspace scripts` (with `HOSTED_API_URL`) →
  **11/11**: health, unauthenticated routes 401, two anonymous sessions isolated
  (404 on the other's read/submit/still-signing), a fixture completing with
  `source: claude`, repeat submission reusing one extraction.
- **Queue access no longer needs the Queues dashboard toggle**: `QueueStore` uses
  `public.queue_send/queue_read/queue_archive` ([ADR 0019](docs/decisions/0019-queue-access-without-postgrest-schema-exposure.md)).
  `supabase/config.toml` matches the live project, and `.claude/hooks/guard-config-push.sh`
  refuses any `supabase config push` that is not the preview form.
- **Offline verification passes** (commands in `docs/DEPLOYMENT.md`): the Deno
  bundle check — now asserting the worker's background task resolved and that
  `queue_read` ran, since asserting only the 202 is what let ADR 0019's bug ship —
  plus `verifyHostingDatabase.mjs` in disposable Postgres.
- **Tests:** pipeline 244 · app 144 · scripts 106 (excluding `rlsIsolation`) · api 45 · coach 41 · skill-registry 37 · supabase-client 35 · workers 19.
- **The app keeps phone-side extraction and both overlay passes**; web reviewed to
  320px; old render worker deleted, pending-still recovery remains. Reference
  stills rendered (basketball 11/44, golf 5/20, exit 0). The server recomputes
  analysis and never trusts client-computed diffs.

## Not built yet

Apple/Google sign-in · account recovery/linking · real Realtime push (app polls) ·
Android pose extractor (stub) · tennis content · stance_handedness laterality ·
remembering skill selection across screens.

## In flight

- **Tennis is next (#22)** — 20 stroke clips in `scripts/harvest-clips/` are UNREVIEWED.
- **finishHold deferred** from golf's metrics (no ground truth for dropMargin); **GPU delegate unresolved** — CPU parity proven, Simulator GPU crashes.

## Blocked / needs a human

- **Three device checks remain (#8).** The proven run used a library pick, so the
  camera path is untested (recording, 20s cap, flip, framing guide, fresh-clip
  orientation), as are SecureStore surviving a cold start and how the overlays
  look. Rebuild on EAS, never locally — the Swift 6.2 vs Xcode 16.2 gap only blocks
  a local build — and note EAS builds **committed** code. A dev client reads
  `extra` from the Metro manifest, so `app/.env` picks the API at `expo start
  --dev-client` time, no rebuild.
- **`expo start --web` cannot reach the hosted API**: `API_ALLOWED_ORIGINS` is
  empty, so the browser gets no `access-control-allow-origin`. Phones unaffected;
  React Native does not enforce CORS.
- **Hosted load is unmeasured** — no 20-second clip run on hosted Edge Runtime.
  `supabase functions logs` does not exist in CLI 2.111.0; use the dashboard.
- **scripts/harvest-inbox clips are UNREVIEWED**; review before use. **Camera
  angle computed, stored, ignored (#40)** — advisory only. Live
  `rlsIsolation.test.ts` (database-level) still unrun; acceptance proves isolation
  at the API only. Scripts typecheck has pre-existing errors in
  `verifyRotationHandling.ts`. Google OAuth unavailable.

## Process

Work lands on main directly (ADR 0008). CI disabled. Required gates: `npm test --workspace pipeline`; `npm run check-state --workspace scripts`.
Handoff: `SESSION-NOTES.md`. Architecture and deployment: `docs/`.

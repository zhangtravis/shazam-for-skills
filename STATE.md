# STATE — read this first

**Last updated:** 2026-09-11 · Travis (agent): the backend is deployed to
Supabase and passing live acceptance. The phone is still not pointed at it.

## Works today

- **The hosted backend is live.** `npm run hosted-acceptance --workspace scripts`
  with `HOSTED_API_URL=https://oshmuikxslystkvdomff.supabase.co/functions/v1/api`
  → **11/11**: health, unauthenticated routes 401, two anonymous sessions isolated
  (404 on the other's read/submit/still-signing), a real fixture completing with
  `coachOutput.source === 'claude'`, repeat submission reusing one extraction.
- **Deployed on `oshmuikxslystkvdomff`:** functions `api` + `coach-worker`;
  hosting migrations `20260910164840`, `20260911010602`, `20260911034212`
  (`0011` deliberately unapplied); function secrets; Vault `coach_worker_url` +
  `coach_worker_secret`; `coach-worker-recovery` cron **enabled**, succeeding every
  10s — and `pg_cron` alone drove a stranded job to completion, which proves the
  scheduled-recovery path end to end. Full procedure: `docs/DEPLOYMENT.md`.
- **Queue access no longer needs the Queues dashboard toggle**: `QueueStore` goes
  through `public.queue_send/queue_read/queue_archive` ([ADR 0019](docs/decisions/0019-queue-access-without-postgrest-schema-exposure.md)).
- **Bundles run in Deno with network doubles** (`npm run build-edge`, then
  `deno run ... scripts/edge/verifyRuntime.ts`; flags in `docs/DEPLOYMENT.md`). The
  worker check asserts the background task resolved and that `queue_read` ran —
  asserting only the 202 is what let ADR 0019's bug ship. Not hosted verification.
- **Database operations run in disposable Postgres.** `PG_BIN=/opt/homebrew/opt/
  postgresql@15/bin node --import tsx scripts/verifyHostingDatabase.mjs` → PASS:
  repeat-safe writes, quotas, privileges, wake-up, queue wrappers service_role-only.
- **Tests:** pipeline 244 · app 140 · scripts 86 (excluding `rlsIsolation`) ·
  api 45 · coach 41 · skill-registry 37 · supabase-client 35 · workers 19.
- **The app keeps phone-side extraction and both overlay passes.** MediaPipe iOS
  SDK and shared overlay geometry in place; native rendering and camera flow
  device-unverified; web reviewed to 320px. Old render worker deleted, pending-still
  recovery remains. Reference stills rendered (basketball 11/44, golf 5/20, exit 0).
- Server recomputes analysis; it never trusts client-computed diffs. Read paths
  avoid landmark payloads.

## Not built yet

Apple/Google sign-in · account recovery/linking · real Realtime push (app polls) ·
Android pose extractor (stub) · tennis content · stance_handedness laterality ·
remembering skill selection across screens.


## In flight

- **Tennis is next (#22)** — 20 stroke clips in `scripts/harvest-clips/` are UNREVIEWED.
- **finishHold deferred** from golf's metrics — no ground truth for dropMargin;
  **GPU delegate unresolved** — CPU parity proven, Simulator GPU crashes.

## Blocked / needs a human

- **`app/.env` now points at the hosted API** (`EXPO_PUBLIC_API_AUTH=anonymous`),
  but nothing has run against it: a device needs the build below, and
  `expo start --web` is blocked by CORS - `API_ALLOWED_ORIGINS` is empty.
- **Phone verification remains pending (#8).** Nothing is proven on device. Build
  on EAS, not locally: two iOS `development` builds already succeeded there
  (2026-08-30), both iPhones are registered (Apple team ST4VT3SRN7), and the Swift
  6.2 vs Xcode 16.2 gap only blocks a LOCAL build. EAS builds **committed** code
  and `expo-secure-store` is not committed, so commit first.
- **Hosted load is unmeasured.** No 20-second clip run on hosted Edge Runtime.
  `supabase functions logs` does not exist in CLI 2.111.0 — use the dashboard.
- **scripts/harvest-inbox clips are UNREVIEWED**; review before use. **Camera
  angle computed, stored, ignored (#40)** — advisory only.
- Live `rlsIsolation.test.ts` (database-level) still unrun; acceptance proves
  isolation at the API only. Scripts typecheck has pre-existing errors in
  `verifyRotationHandling.ts`. Google OAuth unavailable.

## Process

Work lands on main directly (ADR 0008). CI disabled. Required gates:
`npm test --workspace pipeline`; `npm run check-state --workspace scripts`.
Handoff: `SESSION-NOTES.md`. Architecture and deployment: `docs/`.

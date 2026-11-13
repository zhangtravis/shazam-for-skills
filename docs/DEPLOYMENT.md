# Supabase backend deployment

The application programming interface (API) and coach worker run as Supabase Edge
Functions on project `oshmuikxslystkvdomff` (Shazam for Skills), deployed
2026-09-11. Hosting migrations are applied, function secrets and Vault entries are
set, and `coach-worker-recovery` is enabled. `scripts/hostedAcceptance.ts` passes
11/11 against the live project - see § Required hosted acceptance for what that
does and does not cover.

Local Deno verification remains a compatibility check, not hosted proof. Re-read
§ Deployment sequence before changing anything live; it is written as the
repeatable procedure, not a one-time log.

## Modal budget — required for every agent

Travis set a maximum of **US$30 total Modal usage per monthly billing cycle** on
2026-11-11 for workspace `fusialabs`, including usage covered by credits. This is
not permission to spend $30 on top of free credits. Keep the workspace-wide hard
usage limit at $30; alerts alone are not a cap. Never raise/remove the limit,
upgrade the plan, or use another workspace to bypass it without Travis explicitly
authorizing that change. If the cap is reached, stop Modal work until the next
cycle or explicit authorization.

Before any GPU (Graphics Processing Unit) run or deployment, verify the workspace
limit in Modal **Settings → Usage & Billing → Workspace budget / usage limit**.
The local CLI can report billing but cannot set this limit. **Confirmed by Travis in the dashboard on 2026-11-11:** “Saved the $30 total-usage cap.”
The agent could not independently inspect the dashboard (browser control unavailable).
Preserve that cap; re-check it before future cloud sessions.

Modal distinguishes gross usage budgets from net spend limits after credits; see
[Modal budgets](https://modal.com/docs/guide/budgets). The gross $30 limit is the
authoritative policy here.

## Current worktree rollout — 2026-09-21

At Travis's explicit request, `codex/results-ui-brainstorm` backend commit `00871f6`
was deployed directly from its clean committed checkout: API v22, coach-worker v21.
It adds clean comparison media, clean-file deletion, and the earlier concise coaching.
Sixteen clean display-reference images were uploaded without replacing annotated stills.
This source and the approved comparison UI were integrated into main on 2026-09-22.
Routine main-based deployments now include these changes.
See the latest `SESSION-NOTES.md` entry for hosted verification.

## Runtime and data flow

The API keeps Fastify's existing routes behind a Fetch adapter; it does not open a
Node listening socket inside the function. The build bundles workspace code and
validated `content/skills/*.json`, with exact installed versions for external npm
imports. Skill edits therefore require rebuilding and redeploying the functions.
Local filesystem skill loading and the unauthenticated local API still work.

Hosted requests validate a Supabase Auth access token before constructing an
owner-scoped `SupabaseStore`. The API stamps ownership, restricts attempt reads
and signing, and filters history. Existing unowned development attempts are not
assigned to anonymous users. The app receives and refreshes anonymous credentials
through `/v1/auth/anonymous` and `/v1/auth/refresh`; it has no Supabase client or
service key. Native refresh tokens use SecureStore; web sessions use sessionStorage.
Anonymous accounts do not provide cross-device history or account recovery.

`submit_extraction_and_enqueue` locks the attempt and atomically saves extraction,
queues coaching, and updates status. Repeated submissions return the saved
extraction. Late invalid submissions cannot overwrite queued or completed work.
The phone still extracts poses and draws both overlay passes; video stays local,
and rendered stills upload directly to Storage using signed URLs.

The private `coach-worker` function consumes one `evaluate_jobs` message per
invocation. Claude requests have a 45-second timeout with automatic provider
retries disabled. The full work deadline is 90 seconds and queue visibility is
120 seconds. Database failures retry up to three processing deliveries; a later
invocation can reconcile a completed write or persist an exhausted timeout.
Completion locks the extraction, reuses existing evaluations, and commits status
with the evaluation. Historical duplicates are preserved. Provider failures still
produce explicit `source: fallback`; successful real-provider proof must assert
`source: claude`. Coaching memory is scoped to the attempt owner and skill.

The API wakes the worker immediately after queueing. A database schedule checks
for visible jobs every ten seconds and wakes the worker if necessary. It starts
**disabled** until secrets and functions are configured. Queue creation alone does
not invoke a function. The local coach launcher retains its pre-migration path;
only the hosted runner uses the new atomic completion operation.

## Build and verify locally

From the repository root:

```sh
npm install
npm run build-edge --workspace scripts
npx --yes deno run --no-config --allow-env --allow-read scripts/edge/verifyRuntime.ts
npm test --workspace pipeline
npm test --workspace api
npm test --workspace workers
npm test --workspace coach
npm test --workspace supabase-client
npm test --workspace skill-registry
npm test --workspace app
npm test --workspace scripts -- --exclude test/rlsIsolation.test.ts
npm run check-state --workspace scripts
```

The Deno check invokes the generated API and worker with network doubles. For the
repeatable database integration test, install PostgreSQL, put its binaries on
PATH, and run `node --import tsx scripts/verifyHostingDatabase.mjs`. On this Mac:

```sh
PG_BIN=/opt/homebrew/opt/postgresql@15/bin node --import tsx scripts/verifyHostingDatabase.mjs
```

This creates and stops a disposable database. Queue, scheduler and outbound
network extensions are test doubles; the transactional SQL itself runs in
Postgres. It verifies repeat-safe submission/completion, quotas, migration replay,
privileges, and scheduled wake-up configuration. Hosted extensions still require
live verification. The existing `rlsIsolation.test.ts` performs live mutations;
run it separately only against the intended project. Repository-wide scripts
checking currently also encounters pre-existing errors in `verifyRotationHandling.ts`.

## Routine deploys

Once the project is set up (§ Deployment sequence), every later deploy is one
command, run after pushing:

```sh
npm run deploy-hosted --workspace scripts             # prints the plan
npm run deploy-hosted --workspace scripts -- --apply  # runs it
```

It deploys `origin/main` from a fresh git worktree - never this checkout, whose
working tree can hold another session's uncommitted edits - after running the
gates, the edge build and the Deno runtime check there. It then refuses to
continue if stored reference phases disagree with the code being deployed
(`verify-reference-phases --fail-on-drift`): the api re-derives every attempt
with that code and diffs it against bands built from the stored phases, so the
order is always `reanalyze-references --apply`, `rebuild-band`, `render-frames`,
then deploy - and a second gate, `verify-reference-stills`, fails if any
reference still is missing or was rendered from a different frame.
`--allow-reference-drift <skill,...>` exempts only the named skills - for skills
knowingly awaiting re-curation - and keeps the gate blocking for the rest. Then it applies hosting migrations, deploys both functions, deploys the
GPU tracker to Modal (§ GPU tracker), runs `hostedAcceptance.ts` against
production, and prints the usage report. Any failing step stops it.

## GPU tracker (Modal)

Body and object tracking run on a GPU server (ADR 0022): `tracker/modal_app.py`, the
Modal app `skill-issue-tracker`, a thin shell around `tracker/src/tracker/service.py`.
It has two functions:

- `submit` (CPU web endpoint): `POST` a camelCase `TrackRequest` with
  `Authorization: Bearer $TRACKER_SUBMIT_TOKEN`; it answers `202 {"callId"}` and
  starts `track` without waiting (401 on a missing or wrong token, 400 on a bad body).
- `track` (one `A10` GPU, 900 s timeout, 16 GiB host memory, no Modal retries):
  downloads the video from the signed URL the api minted, tracks every frame, PUTs
  the gzipped `ClipTracks` JSON to the signed upload URL it was handed
  (`Content-Type: application/gzip`, no `Content-Encoding`), then POSTs
  `{clipId, status, trackerVersion, gpuSeconds, stageSeconds, error?}` to the callback
  URL with `x-tracker-secret: $TRACKER_CALLBACK_SECRET`. "ok" is sent only after the PUT
  succeeded; the callback is tried 3 times (2 s, then 4 s apart). Scripts pass
  `callbackUrl: null` and poll Storage instead.
- While `track` runs it also POSTs `{clipId, status: "progress", stage, fraction}` to
  the same callback URL, at most once a second (best-effort). The api stores it in
  `video_clips.tracking_progress` (only while the attempt is `tracking`), answers 200
  rather than 204 so the coach worker is not woken, and the attempt view returns it
  as `trackingProgress` for the app's progress bar. It rides on the callback URL, not
  a new request field, because the api deploys before the tracker and the tracker
  refuses unknown request fields.

**Reading the tracks object:** it is a gzip file, not gzip-encoded JSON, so Storage
returns the compressed bytes unchanged and every reader must gunzip it explicitly
(the body starts with the gzip magic bytes `1f 8b`) before `JSON.parse`.

The tracker never talks to Supabase and holds no Supabase key: it only GETs, PUTs and
POSTs the URLs in each request. The video is deleted from the container when the job
ends. A job Modal kills at the 900 s timeout sends no callback; the api's tracking
timeout covers that case. Two size limits turn what would otherwise be a crash into an
error callback:
- a download over 500 MB is refused ("the video file is too large");
- a clip whose decoded frames would not fit in memory is refused before tracking
  starts ("the video is too long to track").

Frames are decoded at most 1920 px on the long edge, so a 4K clip costs what a 1080p
one does; that allows about 65 s at 30 fps or 32 s at 60 fps.

**One-time setup** (no Modal account exists yet, so none of this has run):

```sh
uv tool install modal==1.6.3   # the Modal CLI (the version tracker/pyproject.toml pins), outside any venv
modal token new                # log in (opens a browser)
modal secret create skill-issue-tracker \
  TRACKER_SUBMIT_TOKEN=$(openssl rand -hex 32) TRACKER_CALLBACK_SECRET=$(openssl rand -hex 32)
```

The api needs the same two values, so put them in the private environment file of
§ Deployment sequence step 4 along with the other two settings it reads (set with
`supabase secrets set`; the api's server-tracking routes are what read them):

| Variable | Value |
|---|---|
| `TRACKER_SUBMIT_URL` | the `submit` URL `modal deploy` prints: `https://<workspace>--skill-issue-tracker-submit.modal.run` |
| `TRACKER_SUBMIT_TOKEN` | the value in the Modal secret |
| `TRACKER_CALLBACK_SECRET` | the value in the Modal secret |
| `API_PUBLIC_URL` | the api's public base URL; the callback goes to `${API_PUBLIC_URL}/v1/internal/tracker-callback` |

Rotating either secret means writing the new value to both homes together
(`modal secret create --force ...` and `supabase secrets set`).

**Deploys.** `deploy-hosted --apply` first checks that the `modal` CLI is installed,
logged in and that the `skill-issue-tracker` secret exists, and stops with the commands
above if not, before anything touches production. It then runs
`modal deploy tracker/modal_app.py` from the same clean worktree, after the Edge
Functions. Modal builds the image remotely: dependencies exactly as `tracker/uv.lock`
pins them (extras `gpu` and `serve`), plus the model weights, fetched at image build
time and never while serving: the MediaPipe pose model (pinned by sha256) and the
OWLv2 snapshot (pinned by revision). SAM 3 and TrackNet weights are not in the image
until ADR 0023 picks them; an object routed to them fails its job with a clear error.

**Cost.** Every callback carries `gpuSeconds` (the wall-clock seconds `track` ran,
which is what Modal bills); the api sums them for the usage report. The GPU is an A10;
tracker 1.0.0 measured 51.0 GPU seconds for a 78-frame forehand clip (2026-11-11) and
96.6 s for a 105-frame phone clip; 1.1.0 tracks a 245-frame 1080p clip in 13.9 s plus
about 8 s of container start-up (tracker/README.md § Speed). The callback's
`stageSeconds` says where a slow job's time went; the api logs it.

## Cost and growth

The 2026-09 "Egress Exceeded" notice came from leaks that had been visible in the
database for weeks: stills re-downloaded on every poll, ~4,000 full landmark-row
reads, 562 MB of storage no request could reach, and a cron log on course for
~550 MB a year. What now keeps each from coming back:

| Leak | Guard |
|---|---|
| Full `pose_extractions` rows (landmarks) returned to a caller | `supabase-client/test/egressGuards.test.ts` fails on any unprojected read |
| Supabase queried outside the store, where those guards do not reach | `scripts/test/supabaseAccessBoundary.test.ts` |
| Images re-downloaded because signed URLs change every response | `app/test/remoteImages.test.ts` requires `stillSource` (cache key = path + version) |
| Landmarks stored as float noise (~3x the needed size) | `pipeline/src/quantize.ts`, applied in the app, `api/` and the store |
| Storage no request can reach | `npm run prune-storage --workspace scripts` (dry run by default) |
| Reference stills left showing old frames after a re-analysis | renders stamp `user_metadata.frame`; `verify-reference-stills` (a deploy gate) and the usage report fail on a mismatch |
| Unbounded `cron.job_run_details` | hourly `purge-cron-run-details` (migration `20260915120000`) |
| Landmarks stored at full float precision by an older write path | `npm run backfill-quantized-landmarks --workspace scripts` (dry run by default; refuses any row whose analysis would move) |
| Test accounts piling up as monthly actives | `hostedAcceptance.ts` deletes the two it creates |

Check the budgets after any deploy and before sharing a build widely:

```sh
npm run usage-report --workspace scripts
```

It is read-only, uses the linked project, and exits 1 when a budget (set at 70%
of the free-plan quotas, plus zero unreachable storage) is exceeded. Egress is
not visible from SQL: read Organization -> Usage in the dashboard.

Two numbers it prints as context rather than budgets, because they track a
lever rather than a regression: landmark bytes per attempt, and **stills bytes
per attempt** - the largest thing an attempt writes (four phases, written
twice). Both rasterizers now encode at JPEG 0.8 (from 0.9: -32%, measured, no
visible difference) and render at `OVERLAY_STYLE.maxRenderEdge` (1280 on the
longest edge: a 1920x1080 reference still went 208 KB -> 114 KB, and a 1080x1920
phone still renders at 720x1280 instead of full size). The cap also makes the
plan's absolute stroke widths mean the same thing in both rasterizers, which
they did not before. `StillRenderSize.swift` holds the Swift half and
`app/lib/stillRenderSizeSwift.test.ts` fails if the two constants diverge.
**The phone half of both changes needs an EAS build to take effect**; reference
stills are already re-rendered.

**Pruning.** Never delete Storage objects with hand-written SQL rules. On
2026-09-15 one compared still folder names to extraction ids, did not know about
`referencePresentation`'s `-review-v1` folders, and deleted tennis-forehand's
reviewed reference stills. `prune-storage` derives reachability from the same
functions `api/` signs with, and re-checks every served still after deleting.

## Deployment sequence

1. Confirm the account and project, then link:

   ```sh
   supabase projects list
   supabase link --project-ref oshmuikxslystkvdomff
   ```

2. Review the new migration files and apply only the hosting migrations:

   ```sh
   node --import tsx scripts/hostingMigrations.ts
   node --import tsx scripts/hostingMigrations.ts --apply
   ```

   The first command is a preview. The second uses the linked project and records
   each migration and its history entry in the same transaction. It skips entries
   already recorded, so re-running it is safe. The list lives in
   `HOSTING_MIGRATIONS` in that file; add new hosting migrations there.
   **Do not substitute a blanket `supabase db push`: migration `0011` is an
   unrelated, unapplied cleanup that deletes old queue infrastructure.**

   `20260911034212_queue_access_via_public_schema.sql` is what lets the worker
   read its queue at all. Without it `QueueStore` needs the Queues dashboard
   toggle described in `0006_queues.sql`, and a project without that toggle
   enqueues jobs and silently never runs them - see
   [ADR 0019](decisions/0019-queue-access-without-postgrest-schema-exposure.md).

3. Anonymous sign-ins must be on. They are, for `oshmuikxslystkvdomff`, declared
   by `enable_anonymous_sign_ins` in `supabase/config.toml`.

   **`supabase config push` is not a partial override, and it is not safe to run
   blind.** It sends every setting it manages, and any key the file omits is
   pushed as the CLI's own local-development default rather than left alone. On
   2026-09-11, when `config.toml` declared only four keys, one push rewrote the
   live project: it dropped `pgmq_public` from the exposed API schemas (breaking
   the coach worker's queue reads for the rest of the session), disabled TOTP
   enrolment and email confirmations, shortened the email OTP to 6 digits, and cut
   the email rate limit from one minute to one second.

   Two traps make this easy to hit:

   - The CLI detects agent execution (`--agent auto`, the default) and **applies
     without prompting at all**.
   - Even with `--agent no`, each service prompt is `[Y/n]`, so a prompt that
     reaches **end of file answers yes**. Piping a single `n` protects only the
     first service.

   The only safe preview is one `n` per service prompt, and reading the diff:

   ```sh
   printf 'n\nn\nn\nn\n' | supabase config push --project-ref oshmuikxslystkvdomff --agent no
   ```

   `config.toml` now records the project's real values, so that command prints
   "up to date" for every service. Keep it that way: a setting changed in the
   dashboard and not mirrored into the file is reverted by the next push. There is
   no `config pull` in CLI 2.111.0. For a single field, prefer a Management API
   PATCH over a push.

   A Claude Code hook enforces this rather than leaving it to whoever reads this
   file: `.claude/hooks/guard-config-push.sh`, wired up as a `PreToolUse` hook in
   `.claude/settings.json`, refuses any `supabase config push` that is not in the
   preview form above, and explains why. It is exercised by
   `scripts/test/guardConfigPush.test.ts`. To genuinely apply a diff, run the
   command yourself from the Claude Code prompt with a leading `!` and answer the
   prompts. Anonymous signup remains subject to Supabase Auth limits;
   authenticated accounts have persistent API quotas of 20 created attempts and
   60 submission requests per hour. Anonymous identity is not a replacement for
   stronger signup-abuse controls before a broad public launch.

4. Create a private environment file outside version control containing:

   ```dotenv
   ANTHROPIC_API_KEY=<existing Anthropic key>
   COACH_WORKER_SECRET=<new random 32-byte secret, encoded as hex>
   API_ALLOWED_ORIGINS=https://your-web-app.example
   ```

   `API_ALLOWED_ORIGINS` may be empty for a native-only app. Set `COACH_MODEL` only
   to override the repository's current default. Never upload the whole
   `scripts/.env`. Supabase supplies `SUPABASE_URL`, `SUPABASE_ANON_KEY` and
   `SUPABASE_SERVICE_ROLE_KEY` to functions automatically.

   ```sh
   supabase secrets set --project-ref oshmuikxslystkvdomff --env-file /path/to/private/hosting.env
   npm run build-edge --workspace scripts
   supabase functions deploy api coach-worker --project-ref oshmuikxslystkvdomff --use-api
   ```

   Keep no plaintext copy of `COACH_WORKER_SECRET` on disk. After step 5 its two
   live homes are the function secret store and Vault, neither of which reads
   back; rotating it means writing a new value to both together.

   Both functions have gateway JSON Web Token (JWT) verification disabled because
   their handlers enforce different authentication contracts. The API verifies
   user tokens remotely; the worker requires its separate private secret.
   Never remove the handler checks.

5. In Supabase Vault, add `coach_worker_url` with value
   `https://oshmuikxslystkvdomff.supabase.co/functions/v1/coach-worker`, and
   `coach_worker_secret` with the exact same worker secret. Do not place secrets
   in committed migrations. After verifying the private worker returns 401
   without credentials and 202 with the secret, enable recovery:

   ```sql
   select cron.alter_job(
     (select jobid from cron.job where jobname = 'coach-worker-recovery'),
     active := true
   );
   ```

6. Configure the phone's build environment:

   ```dotenv
   EXPO_PUBLIC_API_URL=https://oshmuikxslystkvdomff.supabase.co/functions/v1/api
   EXPO_PUBLIC_API_AUTH=anonymous
   ```

   Restart Expo for configuration changes. **A new native development build is
   required** because this change adds `expo-secure-store`. Do not assume a
   JavaScript reload adds the native module. Keep the local URL while deployment
   is pending.

## Required hosted acceptance

Most of this is automated. `scripts/hostedAcceptance.ts` runs the whole app flow
against the live project and prints one line per check:

```sh
HOSTED_API_URL=https://oshmuikxslystkvdomff.supabase.co/functions/v1/api \
  node --import tsx scripts/hostedAcceptance.ts
```

It **mutates the target project**: two anonymous accounts and one attempt per run,
and one real Anthropic call. The URL is required rather than defaulted, so it
cannot run against a project by accident. Observed 2026-09-11, 11/11:

- `/health` returns 200; unauthenticated attempt routes return 401.
- Two anonymous sessions are issued; the second cannot read, submit to, or obtain
  still-upload URLs for the first's attempt (404 on all three), and its history is
  empty while the owner's contains the attempt.
- A real fixture extraction (`pipeline/test/fixtures/real-clip-free-throw-right.json`)
  submits, the four returned signed still-upload URLs accept a PUT, and the attempt
  reaches `complete` with `coachOutput.source === 'claude'`. `source: fallback`
  means canned text from a failed provider call and fails the check.
- A repeat submission returns the same `extractionId`; the database holds exactly
  one `pose_extractions` and one `attempt_evaluations` row for the attempt.

The scheduled recovery path was proven separately, and by accident, which is the
better proof: the attempt stranded by the `pgmq_public` bug (ADR 0019) drained and
completed with `source: claude` after the fix was deployed, with no API wake-up
involved - `pg_cron` alone delivered it.

Still not covered, and still needing a person:

- **Load.** Test the largest supported 20-second clip on hosted Edge Runtime and
  measure resource use and latency. Local tests do not establish hosted memory or
  CPU limits, and the acceptance fixture is a small one.
- **Fallback rate over time.** Inspect Cron and function logs for real failures.
  Note that `supabase functions logs` does not exist in CLI 2.111.0 - read them in
  the dashboard, or query `net._http_response` for the scheduler's own view.
- **The phone.** See `STATE.md`; a new native build is required for SecureStore.

## Rollback

Point the app back to the local API and disable `coach-worker-recovery` with
`cron.alter_job(..., active := false)`. The migrations are additive and the local
launchers remain compatible; leave new tables/functions in place while diagnosing
rather than dropping data. Rotate the worker secret in both Vault and function
secrets together. Do not run a second legacy worker against the same queue while
verifying the hosted worker's retry behavior.

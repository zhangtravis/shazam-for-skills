# Session notes

Newest first. One entry per work session. Written for each other, not for Claude.
Plain language. If you use a term, use the real name of the thing.

---

<!-- PREPEND NEW ENTRIES DIRECTLY BELOW THIS LINE -->

## 2026-09-11 — Travis (agent): the backend is deployed, and a phone has used it

**TL;DR:** the hosted backend is real, and a real iPhone completed an attempt on it
end to end. Read the `supabase config push` warning below before you touch project
settings - it cost this session an outage.

**What changed:** The Supabase rollout in the previous entry actually ran. On project
`oshmuikxslystkvdomff`: the two hosting migrations applied, function secrets uploaded,
`api` and `coach-worker` deployed, Vault given `coach_worker_url` and `coach_worker_secret`,
and the `coach-worker-recovery` cron job enabled.

**Read this part even if you skip the rest.** `supabase config push` is not a partial
override and it is not safe to run blind. It pushes every setting it manages, and any key
your `config.toml` omits goes up as the CLI's *local-development* default rather than being
left alone. Ours declared four keys. One push - aimed at turning on anonymous sign-ins -
rewrote the live project: dropped `pgmq_public` from the exposed API schemas, disabled TOTP
enrolment and email confirmations, shortened the email OTP to 6 digits, and cut the email
rate limit from 1 minute to 1 second. Worse, it applied with no prompt at all, because the
CLI detects agent execution and auto-confirms; and with `--agent no`, each service prompt is
`[Y/n]`, so a prompt that hits end of file answers *yes*. The only safe preview is one `n`
per service prompt:

```sh
printf 'n\nn\nn\nn\n' | supabase config push --project-ref oshmuikxslystkvdomff --agent no
```

All of it is restored, and `supabase/config.toml` now records the project's real values, so
that command prints "up to date" for every service. Keep it that way: a setting you change
in the dashboard and do not mirror into that file gets reverted by the next push. There is
no `config pull` in CLI 2.111.0.

You should not have to remember any of that. `.claude/hooks/guard-config-push.sh`, wired up
as a `PreToolUse` hook in the new `.claude/settings.json`, now refuses any `supabase config
push` that is not the preview form, whoever or whatever runs it, and prints the safe command
in the refusal. `scripts/test/guardConfigPush.test.ts` covers it - including the two ways the
guard itself failed while being written, both of which looked fine on inspection: `grep -o`
exiting 1 on no match let a BARE push through under `set -e`, and a command-splitting attempt
using escapes BSD `sed` does not honour silently stopped matching `cd app && supabase ...`.

That push is also what caused the outage below - worth reading even if you never touch the
backend, because every signal said the system was healthy. The first live attempt hung in
`analyzing` forever. The worker
deployed, answered the 401/202 auth contract correctly, and `pg_cron` woke it every ten
seconds with `net._http_response` recording an unbroken run of `202 {"accepted":true}`.
The queue said otherwise: depth 1, `read_ct` **0**. The job was enqueued and never read.
PostgREST, asked directly, gave the reason - `PGRST106 Invalid schema: pgmq_public`.

`QueueStore` read the queue through the `pgmq_public` schema, which is reachable over
PostgREST only while that schema is exposed - which the config push had just undone. The
hosted *enqueue* never noticed,
because it runs as SQL inside `submit_extraction_and_enqueue` and never crosses PostgREST.
So a half-configured project accepts work and silently drops it. The failure landed in
`EdgeRuntime.waitUntil`, after the 202 was already returned, which is why nothing outside
the database could see it.

Fixed in code rather than only restoring the setting, per Travis's call: migration
`20260911034212_queue_access_via_public_schema.sql` adds `public.queue_send` /
`queue_read` / `queue_archive` (SECURITY INVOKER, execute revoked from `anon` and
`authenticated`, granted to `service_role`), and `QueueStore` calls those. `public` is
always exposed, so the toggle stops being a deployment dependency. Reasoning and the
measurements are in [ADR 0019](docs/decisions/0019-queue-access-without-postgrest-schema-exposure.md).

Two verification gaps that allowed this are also closed. `scripts/edge/verifyRuntime.ts`
was printing PASS while that exact read failed against its own network double, because it
asserted the worker's 202 - which is returned before any work happens; it now records every
RPC the bundle issues, fails on a rejected background task, and requires `queue_read` to
have been called. And `scripts/hostedAcceptance.ts` is new: it runs the whole app flow
against the live project and prints one line per check.

**What this means for you:** The hosted backend is real and you can point things at it -
`https://oshmuikxslystkvdomff.supabase.co/functions/v1/api`. Three things to know:

1. **`app/.env` now points at the hosted API** with `EXPO_PUBLIC_API_AUTH=anonymous`.
   Nothing has run against it yet. A device needs a new native build because
   `expo-secure-store` is a native module - build it on **EAS**, not locally: the Swift 6.2
   vs Xcode 16.2 gap only blocks a local build, two iOS `development` builds already
   succeeded on EAS (2026-08-30), and both iPhones are registered (Apple team ST4VT3SRN7).
   EAS builds *committed* code, so `expo-secure-store` has to be committed first. A dev
   client reads `extra` from the Metro manifest, so `app/.env` on the laptop supplies the
   API URL at `expo start --dev-client` time - nothing needs baking into the build.
   `expo start --web` is separately blocked by CORS: `API_ALLOWED_ORIGINS` is empty, so the
   browser gets no `access-control-allow-origin` and every call fails as
   `TypeError: Failed to fetch`. React Native does not enforce CORS, so this does not affect
   a phone. The open device issue is **#8**, not #44 (which is closed, and is the overlay work).
2. **`npm run hosted-acceptance --workspace scripts` mutates the project it is given.**
   Two anonymous accounts, one attempt, one real Anthropic call per run. It requires
   `HOSTED_API_URL` explicitly so it cannot hit a project by accident.
3. **If you are running a worker locally against the hosted project, pull first.** The old
   `QueueStore` calls `pgmq_public` and that schema is not exposed, so a stale checkout
   reads nothing and looks idle rather than erroring.

Also: `supabase config push` is not safe for this project. Its diff against remote wanted to
drop `pgmq_public` from the exposed API schemas and turn off MFA enrolment and email
confirmations, because our `config.toml` only names a few keys and a push rewrites the rest.
Change single Auth settings in the dashboard. `supabase functions logs` does not exist in
CLI 2.111.0 either - read function logs in the dashboard, or query `net._http_response`.

**The phone works.** EAS `development` build `dda4a325` from commit `131d9af`
(built in the cloud - the Swift 6.2 vs local Xcode 16.2 gap only ever blocked a
*local* build, and two iOS builds had already succeeded on EAS back on 2026-08-30).
Installed on a registered iPhone, pointed at the hosted API through `app/.env`, it
created an anonymous account and completed a library-picked golf clip: attempt
`5db23577`, `complete`, owned, one `ios_ondevice` extraction, `coachOutput.source`
= `claude`. That is the first attempt in this project owned by a real account.

Three device checks are still open, tracked on **#8** (not #44, which is closed and
is the overlay work - `STATE.md` had that reference wrong): the camera capture path
is untested because the proven run used a library pick, SecureStore surviving a
cold start is unproven, and nobody has looked at whether the overlays line up.

**Verified:** hosted acceptance 11/11 against the live project, including a real fixture
reaching `complete` with `coachOutput.source === 'claude'` and exactly one `pose_extractions`
and one `attempt_evaluations` row for the attempt. The scheduled recovery path proved itself
by accident: the attempt stranded by the bug above drained and completed with `source: claude`
once the fix deployed, delivered by `pg_cron` with no API wake-up involved. Local: pipeline
244, app 140, scripts 86 (excluding `rlsIsolation`), api 45, coach 41, skill-registry 37,
supabase-client 35, workers 19. Disposable-Postgres verification PASS including the new
privilege assertions. Deno runtime verification PASS with the strengthened checks.
`npm run check-state --workspace scripts` → ok. No commit or push made.

---

## 2026-09-10 — Travis (agent): the app is now called Skill Issue, and it has an icon

**What changed:** The Expo app's display name is `Skill Issue` instead of
`Shazam for Skills`, and it has a real app icon for the first time — before this it
shipped Expo's default. The icon is three SVG layers in `app/assets/icon/`: a
measured limb in telestrator yellow, the reference limb it should have matched
ghosted 34 degrees behind it, and the joint they pivot on. The gap between limb and
joint makes the pair read as an exclamation mark. Default, dark, tinted, Android
adaptive and favicon variants are all rendered from those sources; the rationale and
the regeneration command are in `app/assets/icon/README.md`.

`StudioHeader` now draws the same mark at 34 px next to a `skill issue` wordmark
instead of the old three-bar wave, and `app/app/index.tsx`'s footer says the new
name. Two tests in `app/components/studio.test.tsx` lock the header's
accessibility label to `app.config.js`'s `name` and check that every icon path the
config points at exists on disk.

**What this means for you:** Only the display name moved. `slug`, `scheme`,
`bundleIdentifier` and the Android `package` are all unchanged, so the EAS project
still resolves, existing development builds still install over each other, and no
deep link breaks. The repository, the workspaces and the Supabase project keep the
`shazam-for-skills` name — renaming those is a separate decision nobody has made.
If you want the icon in an Xcode-native build, feed the three layer SVGs to Icon
Composer rather than the flattened PNGs.

**Verified:** `npm test --workspace app` → 140 passed (was 138). `npm test
--workspace pipeline` → 244 passed. `npm run check-state --workspace scripts` → ok.
Rendered the header at `expo start --web` and read the mark at full size and at
34 px; the icon was checked at 1024, 180, 60 and 29 px and under the Android circle
mask.

---

## 2026-09-10 — Travis (agent): Supabase backend implementation; rollout pending

**What changed:** Added Supabase API and private coach-worker function entry points,
workspace/skill bundling, and a Fetch adapter preserving the existing API routes.
Hosted requests authenticate anonymous Supabase accounts, stamp ownership, scope
history and coaching memory, and enforce persistent per-account attempt quotas.
The app stores refresh credentials securely and coalesces session refreshes.

Coaching now has a bounded hosted runner and explicit provider deadlines. New
additive migrations atomically submit/enqueue and complete evaluations, preserve
existing duplicate history, and define scheduled recovery (initially disabled).
Review caught and fixed late invalid submissions overwriting completed work and
archive failures turning successful evaluations into errors. Local launchers keep
the pre-migration behavior so existing local development can continue.

**What this means for you:** Nothing changes in the running hosted project yet.
Automatic approval review rejected the live migrations, secret upload and Auth
setting change; none ran. The local CLI is linked to Shazam for Skills, but no
function has been deployed. Use [the deployment guide](docs/DEPLOYMENT.md) after
production approval. Do not run blanket database push: pending migration 0011 is
unrelated cleanup. The app now depends on SecureStore, so hosted phone testing
requires a new native development build. Keep the local API URL until rollout.
Anonymous accounts are per installation; existing unowned attempts stay private
to development and are not assigned to newly created identities.

**Verified:** pipeline 244, API 45, workers 19, coach 41, data layer 30,
skill-registry 37, app 138. Offline scripts suite 75 (excludes live row-isolation).
Generated function bundles run in Deno with network doubles; disposable Postgres
passes the real transactional SQL, quota/replay/privilege and scheduler tests.
Required `npm run check-state --workspace scripts` → checkState: ok.
Package typechecks pass except scripts' pre-existing verifyRotationHandling.ts
errors. Live row-isolation initially failed on sandbox networking; no live test
success or hosted runtime performance is claimed. Phone testing remains pending.

Unrelated skills-lock.json and .agents/skills/apple-design changes were preserved;
git pull refused because of those pre-existing edits. No commit or push made.

---

## 2026-09-09 (latest) — Travis (agent): the UI redesign is merged into `main`

**TL;DR:** `codex/ui-redesign` (two commits, built in the `/private/tmp/shazam-ui-redesign`
worktree off `1b1b0ed`) is now merged into `main` alongside the on-device skeleton-overlay work
that landed in parallel. Nine files were touched by both sides. Four conflicted textually; the
one that mattered was a file git merged *cleanly* and still broke.

**How the two sides overlapped**

The redesign branched from `1b1b0ed`, before `acf0246`/`60cb21c` moved overlay rendering onto the
phone (ADR 0018) and deleted `mocapWorker`. So the branch redesigned the same two screens whose
data flow `main` had just rewritten underneath it.

- `app/app/session.tsx` — conflicted. Took the redesign's whole render tree; `main`'s only change
  there was a comment correcting "mocapWorker writes extraction" to "submit-extraction writes it
  synchronously", so that comment is re-applied above the featured card.
- `app/app/index.tsx` — **merged clean and was wrong.** Both sides edited it, in different hunks,
  so git had nothing to complain about: `main`'s `savePendingStills` → `renderPhaseOverlays` →
  upload-a-PNG sequence and the redesign's studio layout, camera flip and framing guide all
  survived intact. What did not survive was the branch's own screen test.
- `app/test/screens.test.tsx` (new on the branch) mocks every module that reaches
  `expo-file-system`, because that package pulls in `expo-modules-core`, which needs a `__DEV__`
  global that jsdom does not have. `main` then added two more such imports to the screen -
  `../lib/overlayRender` and `../lib/pendingStills` - which the branch's test had no way to know
  about. Post-merge it failed with `ReferenceError: __DEV__ is not defined`, and its upload
  assertion still expected the pre-ADR-0018 behaviour (`file:///frame.jpg`, `image/jpeg`, plus a
  `submitAttempt` call that no longer exists).
- Fixed by mocking those two modules the way the file already mocks `upload` and
  `localVideoStorage`, and by asserting the real merged contract: `renderPhaseOverlays` is called
  with the attempt id, the pre-move still path and the detected side, and the PNG it returns is
  what gets uploaded. `resolvePass1Inputs` is stubbed to return the fallback map - the real
  function is unit-tested in `app/lib/pendingStills.test.ts`, and returning the fallback is
  exactly what it does when `savePendingStills` persisted nothing, which is the case this test
  sets up.
- `app/components/AttemptComparisonCard.tsx`, `app/components/ProcessingBar.tsx`,
  `app/app/_layout.tsx` — merged clean and correct. The redesign's visuals plus `main`'s
  `CalloutRenderer` mount and corrected pipeline comments. `_layout.tsx` keeps the redesign's
  `headerShown: false` on `/session`, since `StudioHeader` is the header now.
- `STATE.md`, `SESSION-NOTES.md`, `docs/session-notes-archive.md` — conflicted, resolved by hand.
  The branch's copy of the 2026-08-23 skill-registry-design entry was dropped: `main` had already
  rotated it into the archive, so keeping it would have duplicated it.

**What this means for you:** the app looks different from top to bottom - shared `StudioHeader`
navigation, a framed viewfinder with corner guides, a front/back camera button (disabled while
recording and without permission), an accessible `ProcessingBar` with a `progressbar` role, and a
phase grid that goes two-up on wide screens. Nothing about the data flow changed: on-device
extraction, pass-1/pass-2 overlay rendering, the 20-second clip cap and the coaching path are all
still `main`'s. If you had `app/` open, expect the theme tokens to have moved -
`colors.telestrator` is still there but the redesign's palette adds `accentSoft`, `improvedSoft`,
`onInk` and `mutedOnInk`, and `layout.wideBreakpoint` is the new responsive switch. Phone
rendering of both overlay passes is still device-unverified; a redesign does not change that.

**Verified after the merge:** `npm install` at the root, then `pipeline` 244, `app` 121,
`scripts` 83, `coach` 40, `supabase-client` 20, `api` 31, `workers` 10, `skill-registry` 32,
`reference-bands` 14 - all passing. `npx tsc --noEmit -p app/tsconfig.json` → exit 0.
`npm run check-state --workspace scripts` → ok.

Housekeeping: this entry and the redesign's own entry put the file at 17, so the two oldest
(2026-08-24 "final review of #11 steps 1-5" and 2026-08-23 "#11 steps 1-5 done") rotated into
`docs/session-notes-archive.md`. Nothing cut, only moved. The prepend anchor had drifted to the
middle of the file on `main`; it is back at the top.

---

## 2026-09-09 — Travis (agent): isolated app UI redesign

Redesigned Record and Sessions in the user-requested separate worktree,
`/private/tmp/shazam-ui-redesign`, on `codex/ui-redesign` from `1b1b0ed`.
The main checkout had active edits, so its attempted `git pull` refused;
nothing was stashed, overwritten, merged or pushed there.

The app now has shared studio navigation, a framed viewfinder, a compact phone
layout, readable capture controls, session history and larger frame comparisons.
Metrics pair the reference range with explicit “In range” / “Focus here” labels.
The underlying recording, 20-second clip limit, analysis, uploads and coaching
remain the existing flow. The camera releases on blur, and returning to Record
reuses its screen rather than stacking new recording routes.

Follow-up: Record now has a front/back camera button, disabled during capture
and without permission. Retake retains the camera choice. The guide asks for
the relevant body parts, including hands; analysis models remain unchanged.
At Travis's request, stopped the web Expo server on 8083. The phone Expo server
on 8084 and API on 8789 remain running; reload the phone demo for this change.

Real browser checks exposed two presentation problems: history thumbnails assumed
“setup”, and cross-skill review pointed to a picker hidden behind its modal.
Thumbnails now use the earliest detected phase. The modal loads its own matching
skill content, including a loading/error/retry state. No backend or native module
changes; the demo displays real records, including existing stub feedback.

**What this means for you:** this is now on `main` - see the merge entry above for how it
landed alongside the on-device overlay work.
Startup instructions and platform limits are in [app/README.md](app/README.md) - the port
numbers in it are whatever you pass to `expo start` / `api`, not fixed. No new native build
dependency. Do not treat browser review as proof of native capture or on-device extraction.

Verified: `npm test --workspace app` → 85 passed; `npx tsc --noEmit -p app/tsconfig.json`
→ clean; `npm test --workspace pipeline` → 237 passed;
`npm run check-state --workspace scripts` → ok; Expo web export succeeded. Browser review: desktop and 375/320-pixel layouts, live basketball/golf
history, filtering, skill selection and review modals. Independent review findings
were fixed. Native iPhone recording/extraction remains unverified this session.

Housekeeping: moved the oldest entry to the archive and restored the prepend
anchor above the newest entry; it had drifted halfway down this file.

---

## 2026-09-09 — Travis (agent): `render-frames` stops claiming success when it renders nothing

**TL;DR:** `scripts/renderExtractionStills.ts` skipped every reference clip whose video was not in
`scripts/downloads/`, then printed `Done. Reference stills cached in the rendered-frames bucket.`
and exited 0. Eleven of eleven clips skipped, zero stills uploaded, and the only thing the caller
saw was a success line. It now counts what actually happened, says both numbers, and exits 1 when
it did nothing. `scripts/downloadReferenceClips.ts` had the same shape and got the same fix.

**What changed**

- `scripts/runReport.ts` is new and tiny: a `RunTally` of `{ completed, skipped }`, `runExitCode`
  (the rule), and `formatRunSummary` (the closing line). It exists as a shared module rather than
  a copy in each script because the exit-code rule is the part worth unit-testing, and a
  `scripts/*.ts` entry point cannot be. `scripts/test/runReport.test.ts` covers it, 10 tests.
- Both scripts now increment a tally in their loop, close with e.g.
  `Rendered 11 extraction(s), skipped 0.`, and set `process.exitCode` from the tally.
  `process.exitCode` rather than `process.exit()` on purpose: `process.exit` can cut off buffered
  stdout, and the summary line is the whole point of the change.
- When the run accomplished nothing the line says so in words too:
  `Rendered 0 extraction(s), skipped 11. FAILED - nothing was rendered.` An exit code is invisible
  in scrollback and in a pasted log; the words are not.
- **A partial run still exits 0.** Having only one skill's clips present locally is a normal
  working state, and failing the whole run for it would make a non-zero exit too noisy to mean
  anything. The skip count in the summary is what keeps a partial run from hiding.
- `downloadReferenceClips.ts`'s "no rows for this skill" early return is untouched. It already
  said `nothing to download` rather than claiming success, so there was nothing dishonest to fix.
- Nothing about the rendering itself changed. `renderKeyFrameStills.ts`, `renderAnnotatedFrame.ts`
  and everything under `pipeline/` are byte-identical.

**How it was proven** (no test suite can cover an entry point, so these were real runs)

- Before the fix, all 11 basketball clips moved out of `scripts/downloads/`: 11 skip lines, the
  `Done.` line, `echo $?` → **0**. That is the defect, observed.
- After the fix, same state: `Rendered 0 extraction(s), skipped 11. FAILED - nothing was
  rendered.`, exit **1**.
- 10 of 11 present: `Rendered 10 extraction(s), skipped 1.`, exit **0**.
- All clips restored (`ls scripts/downloads/*.mp4 | wc -l` → 16; 11 basketball + 5 golf), then the
  real runs: basketball → `Rendered 11 extraction(s), skipped 0.`, 44 uploads, 0 skips, exit 0;
  golf → `Rendered 5 extraction(s), skipped 0.`, 20 uploads, 0 skips, exit 0. Both match the
  counts STATE.md had recorded for the last known-good run.
- `npx tsx downloadReferenceClips.ts golf-iron-swing` → `Downloaded 5 clip(s), skipped 0.`, exit 0.
- Gates: `pipeline` 244 passing, `scripts` 83 passing (was 73), `npm run check-state --workspace
  scripts` → ok.

**What this means for you:**

- If you have a script in `scripts/` that loops and `continue`s past items it cannot handle, it is
  probably lying about its exit code too. `runReport.ts` is three lines of wiring to fix it.
- A `render-frames` run that exits non-zero now means *nothing was rendered*, not "something was
  odd". Read the summary line for the split.
- I removed one stale row from STATE.md's Blocked list: `rlsIsolation.test.ts` was listed as
  needing `SUPABASE_PUBLISHABLE_KEY` in `scripts/.env`. That key is set now and those 12 tests
  pass. If you were counting on that row, it was out of date before this session.
- Nothing else changed. No schema change, no migration, no `app/` or `pipeline/` change.

---

---

## 2026-09-08 — Travis (agent): the phone draws its own skeleton overlays now (#44)

**TL;DR:** The round trip ADR 0017 was managing is gone, not patched. The app no longer uploads
raw attempt stills for a worker to draw on - it draws both overlay passes itself and uploads
finished PNGs straight to `rendered-frames`. `mocapWorker.ts`, the render round trip, and the
`attempt-stills` bucket are deleted from the codebase (recoverable from `f7f4229` if ever needed).
See [ADR 0018](docs/decisions/0018-on-device-overlay-rendering.md) for the full reasoning.

**What changed**

- `pipeline/src/overlay.ts` is new: pure geometry, no filesystem, no canvas. It decides what to
  draw and hands back a renderer-agnostic plan. Two dumb rasterizers consume it -
  `scripts/renderAnnotatedFrame.ts` (node-canvas, Mac, reference clips) and
  `app/modules/pose-extractor/ios/OverlayRenderer.swift` (CoreGraphics, phone, attempts). Neither
  decides any geometry of its own, so they cannot drift apart.
- **Draw order changed on both rasterizers identically:** it used to interleave dim/confident
  strokes and dots, so a confident stroke could draw over a dim joint's dot. Re-rendered stills
  now always draw all strokes, then all dots, then the callout circle - joint dots sit on top,
  every time. If a re-rendered still looks slightly different from an old one you remember, this
  is why, not a bug.
- Pass 2's inputs (the four raw JPEGs + key-frame landmarks) now live on-device at
  `Paths.document/pending-stills/<attemptId>/` until the flaw-callout pass renders successfully.
  `app/components/CalloutRenderer.tsx`, mounted in `_layout.tsx`, watches the live attempt and
  also sweeps anything left pending from a previous launch.
- Deleted: `workers/src/mocapWorker.ts` + its test, `coachWorker`'s render pass and its
  `downloadRawStills` retry, `POST /v1/attempts/:id/submit`, the `render_stills_jobs` queue, the
  `attempt-stills` bucket, `ATTEMPT_STILLS_BUCKET`/`attemptStillPath`. Migration `0011` drops the
  policy/function/queue; `scripts/dropAttemptStillsBucket.ts` drops the bucket itself through the
  Storage API (raw SQL can't touch the S3 bytes).
- [ADR 0017](docs/decisions/0017-no-worker-deletes-raw-attempt-stills.md) is superseded - there's
  no bucket left for the race it was managing to happen in.

**What this means for you:**

- **If you have a `mocap-worker` process running, stop it.** Its queue (`render_stills_jobs`) no
  longer exists in the codebase; once migration `0011` is applied, the queue itself will be gone
  too and a running worker will just error on every poll.
- **Migration `0011` has NOT been applied yet, and `scripts/dropAttemptStillsBucket.ts` has NOT
  been run.** Both are needs-human steps - apply the migration, then run the script (that order;
  the script assumes the policy/function are already gone). Until you do, the app will work fine
  against a project that still has the old bucket/queue sitting around unused - they're just dead
  weight, not a blocker - but the code no longer references them, so a NEW project (or someone
  else's) needs the migration applied before extraction round-trips will resolve cleanly.
- Nothing on a device has actually been verified - the Swift rasterizer typechecks but has never
  drawn a pixel. See `STATE.md`'s "Blocked" section.

**Verified:** `pipeline` 244, `skill-registry` 32, `reference-bands` 14, `scripts` 73, `coach` 40,
`supabase-client` 20, `api` 31, `workers` 10, `app` 73, all passing. `npm run check-state
--workspace scripts` → ok. `npx tsc --noEmit -p app/tsconfig.json` → clean. Not verified: anything
on a device or Simulator.

**Housekeeping:** this entry pushed `SESSION-NOTES.md` back up against its 15-entry cap, so the
oldest entry (2026-08-23, "harvest tool was downloading AV1") rotated into
`docs/session-notes-archive.md`. Nothing cut, only moved.

---

---

## 2026-09-05 — Travis (agent): coachWorker was deleting the stills mocapWorker needed

Both workers were logging `Object not found` for every phase of a golf attempt, and the attempt
finished with no stills at all.

**The two workers were fighting over the same four JPEGs, and one of them deletes.**

- `render_stills_jobs` (mocapWorker) is enqueued by `POST /v1/attempts/:id/submit` — after the
  phone's four PUTs resolve.
- `evaluate_jobs` (coachWorker) is enqueued by `POST /v1/attempts/:id/submit-extraction` — the
  route that *hands the app the upload URLs*. It is queued before the phone uploads a byte.

coachWorker then deleted all four raw stills once it marked the attempt complete. From the pgmq
archive tables for clip `0163728f`:

| time (UTC) | event |
|---|---|
| 01:10:37.742 | `evaluate_jobs` enqueued |
| 01:10:39.874 | `render_stills_jobs` enqueued — so all four stills had uploaded by now |
| 01:10:40.860 | coachWorker finished and deleted all four |
| 01:10:42.912 | mocapWorker ran, empty prefix, rendered nothing |

**This got worse the faster coaching ran.** The 2026-09-01 and 2026-09-02 attempts rendered fine
only because a real Claude call took 11s and mocapWorker slipped in first. `COACH_STUB=1` cuts
coaching to 3s, so the stub breaks it every time — the stub did not cause the bug, it exposed one
that had been there since ADR 0015.

The same ordering also means **coachWorker's pass-2 flaw-callout render has never once had a still
to draw on**, on any attempt ever processed. Invisible, because a phase with no still is
legitimately skipped — a total miss looked identical to a clip with no detected key frames.

Fixed ([ADR 0017](docs/decisions/0017-no-worker-deletes-raw-attempt-stills.md)):

- **coachWorker no longer deletes raw stills.** Neither worker can see whether the other has run,
  so neither may delete. Cleanup moves to a sweep — **issue #43**, not built.
- **coachWorker waits for the stills** instead of assuming them: `downloadRawStills` retries each
  phase for up to 30s, 1s apart. It overlaps the Claude call (the promise is started before
  `generateFeedback`), so a healthy attempt pays nothing and the worst case stays inside the 60s
  visibility timeout.
- mocapWorker untouched — its job is only queued once the uploads are done.

Also: the session screen now renders the processing bar **above** the skill picker, so an arriving
user sees "is it working?" answered before anything else (`app/app/session.tsx`).

**What this means for you:** if you have a worker running, restart it — an old coachWorker process
will keep deleting stills out from under the new one. `attempt-stills` now grows unbounded (about
four small JPEGs an attempt) until #43 lands; that is deliberate, not an oversight. And if you
have ever wondered why the flaw-callout arrows never showed up on an attempt still, this is why —
though whether they show up *now* is unverified, since it needs a real device run.

Verified: `npm test --workspace workers` → 19 passed (two new tests: never deletes, and a still
that arrives late is still picked up), `npm test --workspace pipeline` → 237, `npm test
--workspace app` → 47, `npm run check-state --workspace scripts`. Not verified: anything on a
phone.

**Housekeeping:** this entry pushed the file to 16 entries and `STATE.md` past 60 non-blank lines,
so Richard's 2026-08-23 entry (#39 self-grading guard) rotated into `docs/session-notes-archive.md`
and some older `STATE.md` bullets got tightened. Nothing cut, only moved.

---

---

## 2026-09-01 — Travis (agent): the history list is 9 round trips now, flat

Follow-on from the statement-timeout fix below, which stopped the 500 but left
`GET /v1/attempts?skill=…&limit=50` at ~4s and **176 Supabase round trips for 21 attempts**.

Now **9 round trips, 1.3s — and the same 9 whether one attempt comes back or thirty.**

| | before | after |
|---|---|---|
| golf (6 attempts) | 2752ms | **1166ms** |
| basketball (21 attempts) | 4064ms, 176 trips | **1290ms, 9 trips** |

Three separate N+1s, all gone:

1. **110 `createSignedUrl` calls** — one per still, five per attempt. Supabase Storage has a plural
   `createSignedUrls`, which signs every path in one request and, verified against real storage,
   reports a missing object **per item** rather than failing the whole call. That last part is what
   made batching safe: an undetected key frame has no rendered still, and "Not detected" has to stay
   a normal outcome rather than becoming a 500. `stillUrlsFor` is now a one-item wrapper over
   `stillUrlsForMany`, so the batched and single paths cannot drift.
2. **21 `getPoseExtractionSummaryById` calls** — fetching an extraction *purely to read its
   `clip_id`*, which the list query's own join already returned. `listAttemptEvaluationsForSkill`
   now surfaces `clipId` on each row (`AttemptEvaluationWithClip`) and the lookups are gone
   entirely, not batched.
3. **21 clip + 21 extraction lookups** — `getVideoClipsByIds` and
   `getLatestPoseExtractionSummariesForClips`, one query each. The latter dedupes newest-per-clip
   client-side, same as `getLatestPoseExtractionsForSkill` already did, and can afford to fetch
   every row because the summary projection excludes `landmarks`.

`buildAttemptView` split into a fetching half and a pure `assembleAttemptView`, so the list builds
rows from batched data and the single-attempt route from individual reads, with one definition of
what an attempt row IS.

**Verified two ways.** A call-count test (`costs a bounded number of round trips no matter how many
attempts come back`) asserts 1 attempt and 30 issue identical call counts, and zero per-attempt
lookups — a count assertion, not a timing one, because timing against mocks measures nothing and
timing against Supabase flakes. And against the real database, every still every attempt reports
was cross-checked one-by-one against storage: **84 objects, 0 mismatches.**

**What this means for you:** if you add a field to an attempt row, add it in
`assembleAttemptView` — both endpoints go through it. If you need a new per-attempt lookup in the
list, batch it, or the round-trip test fails, which is the point of it.

Verified: `pipeline` 237, `api` 29 (+1), `supabase-client` 18 (+6), `workers` 18, `app` 47,
`scripts` 43, `coach` 40, `skill-registry` 32, `reference-bands` 14. `tsc` clean across `api`
(bar the pre-existing `attempts.test.ts:13`), `supabase-client`, `workers`, `app`, `devtools/review`.

---

---

## 2026-09-01 — Travis (agent): the history list 500'd on a Postgres statement timeout

`GET /v1/attempts?skill=golf-iron-swing&limit=50` died with
`getLatestPoseExtraction: canceling statement due to statement timeout`.

**Not a missing index** — `pose_extractions_clip_id_idx (clip_id, created_at desc)` has existed
since `0001_schema.sql`. It was `select('*')`. `pose_extractions.landmarks` is every frame's raw
image+world coordinates, and Postgres TOASTs it out of line, so the row is cheap to FIND and
expensive to RETURN. Measured on a real 600-frame row:

```
select *     -> 2.73 MB landmarks, 957ms
summary cols -> 0.6 KB,            177ms
```

The list endpoint fetched that full row **twice per attempt** (`getPoseExtractionById` for its
`clip_id`, then `getLatestPoseExtraction` inside `buildAttemptView`) and read `landmarks`
**zero times** — `AttemptView` only ever uses id/fps/side/key_frames/features/yaw.

`SupabaseStore` now has `getLatestPoseExtractionSummary` / `getPoseExtractionSummaryById`,
selecting `POSE_EXTRACTION_SUMMARY_COLUMNS` (everything but `landmarks`), returning a distinct
`PoseExtractionSummary` type so a caller that needs landmarks cannot be handed one by accident.
All four `api/` read paths use them. **The full-row reads stay** — `mocapWorker` and `coachWorker`
draw skeleton overlays and genuinely need every frame.

Verified on the real database: that exact URL is `200 in 2752ms` for golf and `200 in 4064ms` for
basketball's 21 attempts, where both were 500s.

**Still slow, and worth knowing before you hit it.** 21 attempts costs **176 Supabase round
trips** — 110 of them `createSignedUrl` (one per still, five per attempt), plus 64 row lookups
from an N+1 in the list route. It scales linearly, and `session.tsx`'s "Recent" filter calls this
once PER SKILL. The fix is batching: Supabase Storage has a plural `createSignedUrls` that would
collapse 110 calls into ~2, and the row lookups would collapse with `.in(...)`. Not done here —
it changes `SupabaseStore`'s surface and the reported bug was the 500.

**A wrong guess worth recording:** I assumed `videoUrl` was dead weight for attempts, since ADR
0015 means an attempt video never uploads. It isn't — **10 of 21 attempts have a real video**,
uploaded before ADR 0015 landed. Don't remove that call.

Verified: `pipeline` 237, `api` 28, `supabase-client` 12 (+5), `workers` 18, `app` 47,
`scripts` 43, `tsc -p supabase-client` clean.

---

---

## 2026-09-01 (later) — Travis (agent): empty COACH panels, and stills cropped to a third

Two bugs off one screenshot of a real golf attempt on the phone. Unrelated causes, both the same
family as everything else in this repo: something fitted to basketball that nobody re-checked.

**1. Every COACH panel read "Not detected" for golf.** `api/src/media.ts` signs
`rendered-frames/<skill>/<extractionId>/<phase>.png` from the primary reference clip's LATEST
extraction. Golf's five reference clips have one extraction each and **none of them had stills**.
The bucket did contain five golf folders with correct `address/top/impact/finish.png` — orphans,
keyed to extraction ids that no longer exist in `pose_extractions`.

Cause: **neither ingest script ever rendered reference stills.** It was a separate manual step
(`npm run render-frames`), run for basketball back when ingestion was `download-references` →
`extract-references` → `render-frames`, and never run for golf. So golf ingested, banded and
analyzed perfectly and was still unrenderable, which is about the least visible way this could
have failed.

Fixed in two places. The data: `download-references golf-iron-swing` then
`render-frames golf-iron-swing`, 4 stills × 5 clips uploaded, verified through the real route —
`GET /v1/attempts/<golf attempt>` now returns four COACH urls where it returned four nulls. The
cause: `scripts/referenceStills.ts` (new) caches stills as part of BOTH ingest paths, next to the
extraction row that keys them, before the clip is archived. It never throws — the extraction row
is already written and re-ingesting is a full Simulator cycle per clip, so it warns and names
`render-frames` as the recovery.

**2. Stills were cropped to ~32% of their width.** `AttemptComparisonCard` hardcoded
`aspectRatio: 9/16` with `contentFit="cover"`. Measured, that constant is exactly basketball's
reference clips (**720x1280**, 0.563) and exactly wrong for golf's (**1280x720**, 1.778):
`0.5625 / 1.778 = 32%` of a landscape frame's width survives. The club, the hands and half the
swing were cropped out of every golf still.

Stills now size to the footage — `app/lib/stillAspect.ts` reads each image's real dimensions on
load, both stills in a pair share one aspect taken from the athlete's own clip so they don't go
ragged, and `contentFit` is `contain` regardless: a coaching still that crops the athlete's feet
out of frame is worse than one with a letterbox.

**What this means for you:** if you ingest a skill from now on, its COACH stills come with it —
nothing extra to run. If you have a skill ingested BEFORE this, it needs `download-references` +
`render-frames` once. And if you add a UI surface that shows stills, do not assume an aspect:
reference clips are portrait for basketball and landscape for golf, and both are correct.

Verified: `pipeline` 237, `api` 28, `app` 47 (+3), `scripts` 43 (+3), `check-state` ok, `tsc -p app`
clean. `tsc -p scripts` errors are confined to `verifyRotationHandling.ts` (pre-existing, `5279a`).
The COACH-still fix is verified against real storage through the real route; the crop fix is
unit-verified only, since no agent here can render a screen.

---

---

## 2026-09-01 (later) — Travis (agent): the app can submit a golf attempt AS golf now

Follow-on from the body-limit fix below. With uploads unblocked, the app still sent every attempt
up as `basketball-free-throw` and analyzed it with basketball's phases, because
`app/app/index.tsx` hardcoded the skill id and `analyzeOnDevice` was handed `undefined` for the
skill definition. Both are gone.

**What `undefined` actually did, measured on a real stored golf clip.** It is worse than "wrong
coaching" — it **throws**:

```
golf-iron-swing — iron-swing-20260827-f32ed9
  AFTER  (served definition): phases {"address":25,"top":70,"impact":102,"finish":143}
  BEFORE (undefined)       : THREW TypeError: Cannot read properties of undefined (reading 'range')
```

`undefined` falls back to pipeline's `PROTECTED_TEST_DEFAULT_*` arrays, so the attempt gets
measured as `elbowAngle`/`kneeBend`/etc., then `alignAndDiff` indexes golf's reference band by
those names, finds nothing, and reads `.range` off `undefined`. In the app that surfaces as
`uploadAndProcess`'s catch-all "Couldn't upload your attempt." So had we only fixed the body
limit, a golf swing would have uploaded and then died with a generic connection error. Basketball
is **byte-identical** before and after — its defaults and its skill file still agree.

**What changed:**

- `api/src/routes/skills.ts`: `/v1/skills/:id/content` gained a nested **`definition`** —
  `{ frameSignals, phases, metrics, validity }`, exactly `analyzeAttempt`'s fourth parameter.
  Nested rather than flat because `metrics` was already taken by *display* metadata
  (`{name,label,unit}`); the two shapes are different and one key meaning both is the
  hand-synced-duplicate trap that made a new skill render nothing. Also note `definition.phases`
  is RESOLUTION order while `phaseOrder` is DISPLAY order — serving one where the other belongs
  changes how phases are detected, silently.
  **`validity` matters by its absence:** a skill that declares no `armRaiseSignal` skips the
  arm-raise gate entirely, which is what golf needs (no release phase). Basketball declares
  `wristY` and keeps its gate.
- `app/lib/onDeviceExtraction.ts`: `analyzeOnDevice`'s `skill` parameter is now **required**,
  not `| undefined`, plus a runtime guard for a server that doesn't serve `definition`.
  `analyzeAttempt`'s own parameter stays optional — that optionality is for server-side callers
  and the golden oracle, and it was only ever the app that shouldn't have been using it.
- `app/app/index.tsx`: `SKILL_ID` const → `skill` state, `SkillPicker` on the **preview** stage
  (the camera screen stays zero-chrome per ui-design.md §1), directly above the button that acts
  on it. All five call sites read the state.
- `app/lib/skillPreference.ts` (new): the choice survives a relaunch, via one small JSON file
  through `expo-file-system` — already a dependency — rather than AsyncStorage, which is a new
  NATIVE module and therefore a new EAS build for one string. **`File` implements `Blob`, so
  `text()` is Blob's async one; `textSync()` is the sync read.** Best-effort both ways, warning
  not throwing, same precedent as `localVideoStorage.ts`. A stored id is reconciled against
  `GET /v1/skills` on mount, since that list is `SELECT DISTINCT skill FROM video_clips` and a
  skill leaves it when its last clip does.

**What this means for you:** `GET /v1/skills/:id/content` is now the single source for both what
the app renders AND what it measures with. If you add a field to `SkillDefinition` that
`analyzeAttempt` reads, add it to `AnalysisDefinition` in `api/src/routes/skills.ts` too, or the
app and the server will quietly disagree about the same clip — which is exactly the class of bug
this entry is about.

Verified: `pipeline` 237, `api` 28 (+4), `app` 44 (+13), `coach` 40, `workers` 18,
`skill-registry` 32, `supabase-client` 7, `check-state` ok, `tsc -p app` clean. The before/after
table above is a real Supabase extraction through the real route, not a fixture. **Not verified on
a device** — no agent here can drive one.

---

---

## 2026-09-01 — Travis (agent): a golf swing hung the app on "Uploading", and it was the API's body limit

Travis filmed a golf iron swing on a real device and the record screen sat on
"Uploading… 0%" forever. A basketball clip through the same build worked. The
`api` log had the answer: `FST_ERR_CTP_BODY_TOO_LARGE`.

**Root cause.** `POST /v1/attempts/:id/submit-extraction` carries EVERY frame's
landmarks in one JSON body (ADR 0015 - the app extracts on-device, the server
re-derives rather than trusting the client), and `buildServer` left Fastify's
**1 MiB default** body limit in place. Measured against a real 240-frame
extraction in `scripts/output/`: **5,020 bytes per frame**. That caps an
attempt at ~209 frames - **about 7 seconds at 30fps**. A basketball free throw
fits under that. A golf swing does not. Nothing about golf was involved: the
same thing happens to a long basketball clip, and it always would have.

**Why it looked like a hang instead of an error.** Two separate things:

1. `api` answers 413 while the phone is still streaming the body, and
   `app/lib/api.ts`'s `fetch` had **no timeout**, so the response never
   surfaced and the promise never settled. Every request now runs under an
   `AbortController` with a 120s ceiling and rethrows as
   `POST /path timed out after 120000ms`, so a stall reaches the error banner.
2. The screen said "Uploading… 0%" from the moment the button was pressed -
   but the first thing that happens is minutes of on-device MediaPipe
   inference, with nothing on the network at all. There is now an `analyzing`
   stage ahead of `uploading` ("Analyzing your form…", spinner, no percentage -
   the native extractor reports no per-frame progress, and a frozen 0% reads
   as broken).

**What changed:**

- `api/src/routes/attempts.ts`: `submit-extraction` opts into a 16 MiB
  `bodyLimit`. Per-route, not server-wide - with no auth in front of this API,
  the other routes have no business accepting a 16 MiB body, and a real-socket
  check confirms `/v1/attempts` still 413s at 2 MiB. 16 MiB is sized from the
  app's own cap: 20s at 60fps is ~1,200 frames ~= 6 MB.
- `app/lib/clipDuration.ts` (new): `MAX_ATTEMPT_DURATION_SECONDS` now lives in
  one place, and `tooLongMessage` rejects an over-long library pick on-device.
  **iOS ignores expo-image-picker's `videoMaxDuration` for a library pick** -
  it only bounds recording inside the picker - so the option that looked like
  it capped this never did. Travis's clip came from Photos.
- `app/lib/api.ts`: the request timeout above.
- `app/app/index.tsx`: the `analyzing` stage, and the duration guard wired in.

**What this means for you:** if you raise `MAX_ATTEMPT_DURATION_SECONDS`, raise
`SUBMIT_EXTRACTION_BODY_LIMIT_BYTES` with it - clip length *is* payload size
here, ~5 KB per frame, and the two numbers are commented as a pair in both
files. Nothing else moves.

**Still open, and it is the bigger one for golf:** `app/app/index.tsx:29` still
hardcodes `SKILL_ID = 'basketball-free-throw'`, and every call in
`uploadAndProcess` uses it. The `SkillPicker` only exists on the session screen,
where it filters history. **The app cannot submit a golf attempt as golf at
all** - Travis's swing went up labelled basketball and was analyzed with
basketball phases. Fixing that needs two things: the picker moved onto (or
shared with) the record screen, and `/v1/skills/:id/content` widened to serve
`frameSignals`/`phases`/`metrics` so `analyzeOnDevice` can stop passing
`undefined` and fall back to pipeline's basketball-shaped defaults (the
follow-up already noted at `index.tsx:245`). Not started.

Verified: `pipeline` 237, `api` 24 (+1: a 600-frame body through the real
route), `app` 31 (+9: `clipDuration`, request timeouts), `check-state` ok,
`tsc -p app` clean. `tsc -p api` still shows only the pre-existing
`attempts.test.ts:13` stale-mock error from `54e5216`. The body limit was also
proven over a real socket, not just `fastify.inject()`: 20s@30fps (2.67 MiB)
and 20s@60fps (5.33 MiB) both 200. **Not verified on a device** - the app half
of this is unit-verified only, same standing blocker as everything else in
`app/`.

---

---

## 2026-08-30 (later still) — Travis (agent): the review UI itself was still basketball-shaped

The server was returning golf's phases correctly but `devtools/review/public/app.js` had its own
`const PHASES = ['setup','dip','release','followThrough']` — a NINTH hardcoded site — used in five
places (stills row, phase-still capture, still captions, the compare-tab scrub anchors, and the
"representative frame" pick). Golf attempts rendered with basketball captions. All five now derive
from the resolved `phases` object.

**Order matters in the UI, and `Object.keys` is not enough.** `key_frames` makes a JSON round trip
through Postgres and comes back scrambled — a real golf row reads `top, finish, impact, address`.
Everything user-facing therefore sorts by FRAME INDEX, which is motion order:
`phasesInMotionOrder()` in `app.js` and a `.sort()` in `stages.ts`'s phase summary. Before that
sort, basketball's own summary was displaying `release=85 dip=29 setup=20 followThrough=92`.

**Two pre-existing bugs surfaced while verifying in the browser, both fixed:**

1. **The feature chart had been plotting nothing at all, for either skill, since #11.** It read
   `f.elbowAngle` off the frame object, but frame signals moved into a per-skill `values` bag in
   the skill-registry refactor — and one of its three hardcoded keys (`wristYImage`) is not a
   signal basketball declares either. So it drew an empty box with three wrong labels. It now
   reads the signal names out of `features[i].values` and plots whatever the skill declares.
   Each series is normalised to its own min/max: units are per-skill now and unknowable here
   (golf mixes degrees ~17 with normalised image coords ~0.42), so one shared axis flattens
   everything against the largest.
2. `kvTable` rendered integer frame indices as `24.0000`. Integers now print as integers;
   non-integers keep 4dp.

**What this means for you:** the review tool is the only end-to-end harness we have while the
`app/` binary is blocked, so it being wrong meant golf looked broken even after the server was
right. If you add a skill, nothing in the UI needs touching.

Verified in a real browser on both skills, not just by test. Golf: `address=24 top=70 impact=102
finish=143`, stills captioned Address/Top/Impact/Finish against the correct frames, chart plotting
golf's six real signals with `handHeight` peaking exactly at `top`. Basketball: `setup=76 dip=83
release=141 followThrough=148`, `Release-is-raise check passed`, `Claude: 3 drill(s)`, 4/4 stills.
Suites unchanged (`pipeline` 237, `coach` 30, `skill-registry` 32, `api` 23, `workers` 18,
`scripts` 40, `app` 19); `tsc -p devtools/review` and `node --check app.js` clean. `devtools/review`
still has no test suite — these are browser-verified, not test-verified.

**Testing on a phone:** the review tool already works there — Node binds all interfaces, so
`http://<laptop-LAN-IP>:4500` loads from any device on the same Wi-Fi (verified against
192.168.0.181). The `app/` itself still cannot be built locally: Xcode 16.2 / Swift 6.0.3 /
macOS 15.0.1 here, and Expo SDK 57 wants Swift tools 6.2. EAS Build is the way around that — it
compiles on Expo's own runners, so the local toolchain stops mattering — and `app/eas.json`
already has the `development` profile. It needs an Apple Developer login + 2FA, which is a
`needs-human` step.

---

---

## 2026-08-30 (later) — Travis (agent): a golf attempt runs END TO END, with real Claude coaching

Ran a real golf swing through the whole pipeline for the first time, via `devtools/review`'s
live-run. `npm start --workspace devtools-review` → POST `/api/live-run?skill=golf-iron-swing`
with `scripts/reference-archive/golf-iron-swing/rory-0s-7s.mp4`:

```
extraction 210/210 · phases address=24 top=70 impact=102 finish=143
metrics 6 · diff 3/5 in band · feedback Claude: 0 drill(s) · rendering 4/4 key-frame stills
[done] ok=true
```

Basketball re-run for regression on `flow-2026-08-02-right.mp4`: `releaseIsRaise passed`,
`Claude: 3 drill(s)`, `4/4 stills`, done. Unchanged.

**Getting there needed three more fixes beyond the phase arrays.**

**1. `devtools/review/stages.ts` was an EIGHTH hardcoded-basketball site** — the earlier sweep
grepped for the literal array and missed this one, which names phases individually. Two bugs:
the phase-detection stage printed `setup=… dip=… release=… followThrough=…`, so golf showed
`setup=undefined dip=undefined …` while still reporting status `ok`; and the release-is-raise
gate ran unconditionally, reading `params.signal` off a `'release'` PhaseDecl and throwing
`runStages: skill has no "release" phase declaring a string params.signal` for any skill without
one. That killed every golf run after extraction had already succeeded. Both fixed: the summary
is built from the resolved phases, and the gate now mirrors `analyzeAttempt`'s own opt-in rule
(`skill.validity?.armRaiseSignal`, skip entirely when absent). Note the old code disagreed with
the real pipeline on WHERE the signal name comes from — they matched for basketball only by
coincidence, since both are `"wristY"`.

**2. `coach` could never call Claude for golf.** Golf ships `drillCatalog: []`, which built
`enum: []` in the tool schema, and the API rejects that outright:
`400 tools.0.custom: Invalid schema: Enum must be a non-empty array`. Every golf attempt fell
back to deterministic coaching, forever, behind one `console.error`. I probed the real API with
three candidate schemas: `enum: []` → 400; `maxItems: 0` → 400 (`'maxItems' is not supported`
under `strict`); **omitting the property and dropping it from `required` → works.** That is the
fix. `parseResult` also had to stop requiring the key (absent is now correct, but any other
non-array value is still rejected), and the system prompt drops its "pick 2 or 3 drills" line
when the catalog is empty. Basketball is untouched — it still gets the enum and still returned
3 drills above.

**What this means for you:** any new skill authored without drills now gets real Claude coaching
instead of silently degrading. If you add a skill, an empty `drillCatalog` is legitimate.

**3. `scripts/harvest-inbox/` clips are UNREVIEWED, and at least one is unusable.** My first
attempt used `pga-11s-24s.mp4` and phase detection collapsed `address` and `top` both onto frame
1 — `handHeightAtTop` then measured exactly 0 against a reference of 1.70. **This is not a
detector bug**: the curated `rory-0s-7s` resolves all four phases correctly on the same code.
Review a harvest clip before treating its output as signal.

`coach` is now 30 tests (24 before, +6). Everything else unchanged: `pipeline` 237,
`skill-registry` 32, `reference-bands` 14, `api` 23, `workers` 18, `scripts` 40, `app` 19,
`supabase-client` 7. `typecheck --workspace pipeline`, `check-state`, and `tsc --noEmit` for
`workers`/`scripts`/`app`/`devtools/review` all clean; `api` still has only the pre-existing
`VideoClipRow.source` error at `api/test/attempts.test.ts:13`.

**Still NOT proven, and the gap is narrower than it looks.** The live-run path uses the
**deprecated Python extractor**, not the on-device iOS one, and it does not touch `api/` or the
`workers` queue at all — it calls the pipeline in-process. So `app/lib/onDeviceExtraction.ts`'s
`extractPhaseStills` and the `api`→`evaluate_jobs`→`coachWorker` path remain unit-verified only.
Both are still blocked on the `app/` binary (STATE.md § Blocked).

Also worth knowing: the review server does not watch files. The one that was running on :4500
had been up since Aug 26 and was serving pre-fix code — restart it after any change or you will
verify the wrong build.

---

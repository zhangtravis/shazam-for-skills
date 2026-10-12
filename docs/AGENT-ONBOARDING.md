# Agent onboarding

For a fresh Claude Code session (or any new contributor) picking this repo up cold. Read this
once, in full, before anything else — it's the fast path to the mental model; everything it
points at is the actual source of truth and wins if the two ever disagree.

This doc is a curated map, not a spec. It will go stale exactly like any other doc — if
something here contradicts `STATE.md`, `docs/ARCHITECTURE.md`, or an ADR, trust those.

## The pitch

Record a video of someone attempting a physical skill (five are implemented: basketball free
throw, golf iron swing, tennis forehand, tennis one-handed backhand, volleyball spike); a pose model tracks their joints, and a pipeline compares the measured form
against a gold-standard reference, frame by frame, producing coaching. Two humans, Travis and
Richard, each on their own machine, each running their own Claude session — assume the other
session has zero context outside this repo.

## Read in this order

1. **This file**, in full — 5 minutes, saves you re-deriving the architecture from diffs.
2. `git pull`.
3. `STATE.md` — what is true *right now*. It's rewritten in place every session, capped at 60
   lines on purpose. If it's more than a session or two old, believe it less.
4. `SESSION-NOTES.md`'s newest entry (top of file, newest-first) — what the other person just
   changed and whether it affects you. This is the only handoff channel that exists; there are
   no PRs or PR descriptions.
5. `docs/SYSTEM-MAP.md` — the current system as diagrams: components, one attempt start to
   finish, pipeline stages, package layers, attempt status. Ten minutes.
6. `docs/ARCHITECTURE.md` — repo layout, the two pipeline entrypoints, the Supabase data model,
   every route, known limitations. Denser than this file; read it next, not instead.
7. `gh issue list --milestone v1` (needs `gh auth login` on whichever machine you're on) — what's
   actually assigned and open. Issues carry the work; this file and `STATE.md` don't track task
   assignment.

Everything else (`docs/PIPELINE.md`, individual ADRs) is reference material — pull it up when a
task actually touches that stage, not before.

## The one thing to internalize before anything else

**Pose extraction moved on-device on 2026-08-09** ([ADR 0015](decisions/0015-on-device-ios-extraction.md)),
and **skeleton-overlay rendering followed it on-device on 2026-09-08**
([ADR 0018](decisions/0018-on-device-overlay-rendering.md)). If anything you read, remember, or
infer from an older commit implies a server-side Python/browser extraction step, or a worker that
downloads a raw attempt still to draw on, it's out of date. Current reality:

- Extraction runs via the **official MediaPipe iOS SDK**, in Swift, on the phone for attempts
  (`app/modules/pose-extractor`) and in the iOS Simulator on a Mac for reference clips
  (`mac-reference-harness/`) — the same source file (`PoseExtractionHarness.swift`), not two
  copies that can drift.
- **Overlay geometry lives in exactly one place, `pipeline/src/overlay.ts`**, and is drawn by two
  rasterizers that decide none of it themselves: `OverlayRenderer.swift` on the phone (attempts)
  and `scripts/renderAnnotatedFrame.ts` (node-canvas) on a Mac (reference clips).
- **Neither the attempt video nor a raw attempt still ever reaches Supabase.** The app draws both
  overlay passes itself and uploads finished JPEGs straight to `rendered-frames`, plus the raw
  landmarks JSON. `video_clips.storage_path` for an attempt row is a schema-required placeholder
  nothing ever writes an object to — known debt, not a bug.
- `workers/src/mocapWorker.ts` **is deleted, not merely repurposed.** There is one worker left,
  `coachWorker.ts` (`evaluate_jobs` → coaching feedback only) — it touches Storage not at all.
- **Dead as production paths, kept only for comparison/history** — don't build against these,
  don't be surprised they're still in the tree: `extractor/` (Python MediaPipe), `scripts/
  pythonExtraction.ts`, `scripts/ingestReferences.ts` (the non-iOS variant), `scripts/
  browserExtraction.ts` (orphaned; kept only as issue #12's accuracy oracle).
- `api/`'s `submit-extraction` route re-derives the diff itself from the raw landmarks the app
  sends — it never trusts a client-computed result. That guarantee is why on-device extraction
  was safe to ship at all. Hosted, every request also carries an anonymous Supabase Auth
  session the API issued, and is metered per user.
- **Not yet done**: the app has run end to end on a real iPhone from a library-picked clip, but
  the camera path, SecureStore cold start and overlay appearance are still open device checks
  (#8) — see `STATE.md`'s "Blocked" section for the current state.

## Architecture in one screen

```
1. App        extracts landmarks on-device (pose-extractor module), then asks
              POST /v1/clip-classification which sport it is (Claude, 4 frames) unless the
              user picked one, then runs pipeline's analyzeAttempt locally.
              Invalid: shown locally, nothing sent.
2. App        POST /v1/attempts {skill}              -> api/ creates video_clips row
3. App        POST /v1/attempts/:id/submit-extraction {landmarks}
              -> api/ re-derives the diff server-side (never trusts the client), saves the
                 extraction + enqueues evaluate_jobs in one transaction, mints one signed
                 upload URL per phase straight to rendered-frames, wakes the coach worker
4. App        draws pass 1 (base skeleton) on-device from landmarks + stills it already has,
              uploads the finished JPEGs directly. No round trip for this pass.
5. coach worker  evaluate_jobs -> re-diffs (cheap, pure) -> real Claude call for feedback ->
                 marks 'complete'. Touches Storage not at all.
6. App        polls GET /v1/attempts/:id every ~2s until status is terminal; on 'complete'
              draws pass 2 (flaw callout) on-device, uploads over pass 1.
```

Hosted, `api` and the coach worker are two Supabase Edge Functions (`docs/DEPLOYMENT.md`);
locally they are a Fastify server and a poll loop. Diagrams of all of this:
`docs/SYSTEM-MAP.md`. Full version with every route, queue and table:
`docs/ARCHITECTURE.md` § "API, workers, and the app".

## Repo map — what to actually read

**Core, read these when touching the relevant area:**

| Path | What it is |
|---|---|
| `pipeline/src/index.ts`, `analyzeReferenceClip.ts`, `analyzeAttempt.ts` | The math core. Pure functions, zero I/O, zero Node-only imports (ADR 0001) — runs identically in a script, `api/`, and (conceptually) anywhere else. Start reading code here. |
| `pipeline/src/laterality.ts`, `canonicalize.ts` | The two newest pipeline stages (which arm is "the" arm; rotating world landmarks into a body-relative frame). Both rewritten recently (issue #42) — don't trust an old mental model of `pickShootingSide`, it's gone. |
| `supabase-client/src/SupabaseStore.ts` | Every real database/storage operation this repo performs, one method each. All Supabase access goes through here or `QueueStore` — never a raw client call. |
| `api/src/` | Fastify routes. Thin on purpose — composes `SupabaseStore`/`QueueStore`, never touches pipeline math or the DB directly. |
| `workers/src/coachWorker.ts` | The one queue consumer left (`pgmq` via Supabase, `evaluate_jobs`). `mocapWorker.ts` is deleted (ADR 0018) — `coachWorker` produces a diff and a coaching call, touches Storage not at all. |
| `pipeline/src/overlay.ts` | The one copy of skeleton-overlay geometry (ADR 0018), consumed by `OverlayRenderer.swift` (phone) and `scripts/renderAnnotatedFrame.ts` (Mac). |
| `app/modules/pose-extractor/ios/PoseExtractionHarness.swift` | The one canonical extraction implementation. `mac-reference-harness/` sources this exact file by path, not a copy. |
| `content/skills/*.json`, loaded via `skill-registry` (`loadSkill`/`listSkillIds`) | One file per movement (five today): frame signals, phases and the strategy that finds each, metrics (each with its own inline tolerance width), laterality config, validity gates, coaching instructions, drill catalog. Adding one: `.claude/skills/adding-a-movement/SKILL.md`. |

**Deliberately skip — kept for history or as a deprecated comparison path, not production:**

- `extractor/` (Python MediaPipe extraction) — superseded, ADR 0015.
- `scripts/browserExtraction.ts` — orphaned, kept only as issue #12's oracle.
- `scripts/pythonExtraction.ts`, `scripts/ingestReferences.ts` — Python path, deprecated.
- `../shazam` — the archived hackathon build. Read-only prior art (`docs/PIPELINE.md` traps,
  real-clip fixtures, documented failure modes), never write to it.
- `../shazam-planning` — pre-build design docs only, not this project's code.

## Data model (one line each — full column-by-column in `docs/ARCHITECTURE.md` § Data model)

Four Supabase tables, each owning exactly one concept, RLS on all four:

- **`video_clips`** — what the clip IS (metadata, storage location, role: reference or attempt).
- **`pose_extractions`** — what was EXTRACTED (one row per extraction *run*, not per clip —
  history is preserved, never overwritten).
- **`reference_bands`** — the AGGREGATE tolerance profile for a skill, one row per skill, pooled
  across every reference clip regardless of camera angle.
- **`attempt_evaluations`** — the COMPARISON result for one attempt, chained to the prior
  evaluation via `previous_evaluation_id` for progress-note memory.

Full DDL: `supabase/migrations/`. Never edit an applied migration — new schema changes are new,
numbered migration files.

## Operating rules (condensed — `CLAUDE.md` at repo root is the full version, not this)

- Work lands on `main` directly, no branches or PRs (ADR 0008).
- Before pushing: `npm test --workspace pipeline` **and** `npm run check-state --workspace
  scripts` must both pass. These are the *only* two gates that exist — CI is disabled.
- Before ending a session: rewrite `STATE.md` to match reality, and prepend one honest
  `SESSION-NOTES.md` entry (including when the honest answer is "nothing changed for you"). This
  is the only handoff channel.
- Put `Closes #N` in the commit message — GitHub still honors this on a direct push to `main`.
- Don't touch an issue assigned to the other human, or edit their in-flight `STATE.md` rows.
- `pipeline/` stays pure — no filesystem, no network, no Node-only imports.
- All storage paths go through `supabase-client/src/paths.ts` — never an inline template string.
- Never commit a conflict marker (`scripts/checkState.ts` catches it, but only if you run it).

## Where to find current blockers

Don't trust the list below to still be accurate — it's a snapshot from when this doc was
written, and `STATE.md`'s own "Blocked / needs a human" and "In flight" sections are the live
version. As of the last time this was checked, the headline items were: the full `app/` binary
has never been built and run end-to-end (an Xcode/Swift-toolchain gap, separately from an EAS
credentials gap); the reference band isn't independently trustworthy yet (#39); computed camera
angle is stored but unused (#40); and two laterality-fragile reference clips need replacing.
Re-read `STATE.md` before acting on any of this — it may already be stale by the time you read it.

## If you get stuck

- `docs/PIPELINE.md` — the implementation guide for the pose-analysis math itself (phase
  detection, tolerance bands, DTW, robustness gates). Read before touching any pipeline stage's
  logic — it documents failure modes that look reasonable but are wrong, and why.
- `docs/decisions/` — one ADR per non-obvious call. `0015` (on-device extraction) and `0003`/
  `0005`/`0009` (laterality and canonicalization) are the ones most likely to explain "why is
  this built this way" for anything you're about to change.
- `ondevice-parity-findings.md` (repo root) — the raw experiment behind ADR 0015, if you need to
  verify a claim rather than take the ADR's summary on faith.

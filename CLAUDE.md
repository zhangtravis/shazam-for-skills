# shazam-for-skills

Record a video of someone attempting a physical skill; a pose model tracks their joints and
the pipeline compares measured form against a reference, frame by frame, producing coaching.

Two humans on two machines, each running their own Claude session. Assume the other session
has zero context outside this repo.

## Session start (do this before anything else)

1. `git pull`
2. Read `STATE.md` — what is true right now
3. Read `SESSION-NOTES.md`'s newest entry — what the other person just changed
4. Read the `CLAUDE.md` in the package you are working in
5. `gh issue view <n>` for the task

## Session end (before any push)

**Work goes straight to `main`. No branches required, no pull requests** — see
`docs/decisions/0008-commit-directly-to-main.md`.

1. `npm test --workspace pipeline` must pass. Unverified is not done.
2. `npm run check-state --workspace scripts` must pass.
   Steps 1 and 2 are the only gates that exist: CI is disabled (§ CI/CD) and there is no PR
   review, so nothing checks a push for you. Skipping them breaks `main` for both of us.
3. Rewrite `STATE.md` to match reality.
4. Prepend one `SESSION-NOTES.md` entry. Fill in "What this means for you" honestly, including
   when the answer is "nothing". **This is now the only handoff channel** — without PR
   descriptions, an unwritten entry means the other person can only find out by reading diffs.
5. Put **`Closes #N`** in the commit message. GitHub honours the closing keyword from a commit
   pushed to the default branch exactly as it did from a PR, so issues still close themselves
   and the board still matches reality.

## Where truth lives

| Question | File |
|---|---|
| I'm new here, or picking this up cold — where do I start? | `docs/AGENT-ONBOARDING.md` |
| What is true right now? | `STATE.md` |
| What changed, and does it affect me? | `SESSION-NOTES.md` |
| How do I add a new movement (tennis, squat, ...)? | `.claude/skills/adding-a-movement/SKILL.md` |
| How does the whole system fit together (diagrams)? | `docs/SYSTEM-MAP.md` |
| What is the architecture, in detail? | `docs/ARCHITECTURE.md` |
| What was the v2 target design, and why? | `docs/design/README.md` (earlier diagrams) |
| How does the pose math work? | `docs/PIPELINE.md` |
| Why was X decided? | `docs/decisions/NNNN-*.md` |
| What is the DB schema? | `supabase/migrations/` |
| What is assigned and open? | GitHub Issues — `gh issue list` |

Issues carry the work. Milestones are `v1` / `v1.5` / `v2`; labels are `phase:*` (sequence),
`area:*` (which package), plus `needs-human` for anything blocked on an action only a person
can take — an Apple account, a secret, a dashboard click. Start a session with
`gh issue list --milestone v1 --label phase:0b-foundations`.

Never duplicate content between these. Link instead. The previous repo's handoff doc grew to
557 lines by becoming a second copy of the architecture, and then nobody read it.

## Rules

- **Modal spending:** obey [the shared Modal budget policy](docs/DEPLOYMENT.md#modal-budget--required-for-every-agent) before any cloud run or deployment. Never change or bypass its cap without Travis’s explicit authorization.

- **Never claim something works without the command that proves it.** `STATE.md`'s
  "Works today" requires the command and its observed output. "Code complete, not yet tested"
  is not a status, it is two different statuses.
- **`pipeline/` stays pure.** No filesystem, no network, no Node-only imports. It runs on a
  laptop today and inside other runtimes later. `scripts/` is where I/O lives.
- **All storage paths go through `supabase-client/src/paths.ts`.** Never an inline template
  string. A reader and a writer drifting on a path convention cost the previous build weeks
  of silent 404s.
- **All Supabase access goes through `SupabaseStore` (rows/storage) or `QueueStore` (pgmq).**
  One method per real operation.
- **Schema changes are migrations**, numbered, in `supabase/migrations/`. Never edit an
  applied migration.
- **Adding a real-clip test assertion beats adding a synthetic one.** Synthetic tests cannot
  catch a change that is only wrong on real, noisy data. See `docs/ARCHITECTURE.md` § Testing.
- **Do not edit an issue assigned to the other human**, or their in-flight `STATE.md` rows.
- **Deploy the hosted backend only with `npm run deploy-hosted --workspace scripts`.** It builds
  from a clean worktree of `origin/main`; a deploy from this checkout can ship the other
  session's uncommitted work. Check `npm run usage-report --workspace scripts` after, and
  `docs/DEPLOYMENT.md` § Cost and growth before adding anything that reads landmarks, serves
  images or writes Storage.
- **Never delete production data with hand-written SQL rules.** Use `npm run prune-storage
  --workspace scripts`; an ad hoc rule deleted live reference stills on 2026-09-15.
- **Never commit a conflict marker.** If you see `<<<<<<<` in a tracked file, resolve it. This
  happened four times in the previous repo. `scripts/checkState.ts` catches them, but with CI
  off nothing runs it for you: `npm run check-state --workspace scripts` before you push.

## CI/CD

**Future work, deliberately deferred while we build the MVP.**
`.github/workflows/ci.yml` still exists and still describes the four verify steps, but the
workflow is **disabled** (`gh workflow disable CI`). Re-enable with `gh workflow enable CI`.

Two consequences: `make verify` does not exist yet (issue #6), and ADR 0007's mechanical
guards are unenforced, so the checks above are manual until CI comes back. Issue #5
(migrations in CI) is deferred with it. Do not invest in CI work unless Travis asks.

## Scope

All new code and writing goes here. `../shazam` is the archived hackathon build: read it for
prior art (`docs/PIPELINE.md` traps, real-clip fixtures, documented failure modes), never
write to it. `../shazam-planning` holds pre-build design docs only.

## Stack facts

- Node workspaces: `pipeline`, `coach`, `supabase-client`, `scripts`, `api`, `workers`, `app`,
  `devtools/*`. `npm install` runs at the **root**.
- Tests: `npm test --workspace pipeline` (no network needed) is the main gate. `coach`,
  `supabase-client`, `reference-bands`, `api`, `workers`, `app` each have their own smaller suites.
- `claude-sonnet-5` **rejects a non-default `temperature` with a 400.** Grounding comes from
  strict tool schemas and forced `tool_choice`, not sampling params. It also runs adaptive
  thinking by default, and `max_tokens` caps thinking plus output together.
- **Pose extraction runs on-device via the official MediaPipe iOS SDK (ADR 0015)**, not server-side.
  `app/modules/pose-extractor` is a real Expo Native Module (Swift); reference clips go through the
  same Swift code via `mac-reference-harness/` in the iOS Simulator, orchestrated by
  `scripts/ingestReferencesIOS.ts`. Building either needs Xcode + `xcodegen` + CocoaPods. `extractor/`
  (Python) still exists and still works but is deprecated — kept for comparison, not production.
- Expo Go is not usable for this project. Use EAS development builds for a real device;
  `expo start --web` reviews sessions but cannot extract a new clip.
- **Accounts are anonymous only, on purpose.** The hosted `api` issues anonymous Supabase Auth
  sessions (`/v1/auth/anonymous`); there is no Apple/Google sign-in. `app/` never talks to Supabase
  directly — only to `api/`, which holds the service key server-side. Don't add a Supabase client
  to `app/`; add a route to `api/` instead.

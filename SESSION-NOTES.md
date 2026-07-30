# Session notes

Newest first. One entry per work session. Written for each other, not for Claude.
Plain language. If you use a term, use the real name of the thing.

Keep entries short enough to read in under a minute. If an entry needs more than that,
the detail belongs in `docs/` and the entry should link to it.

**The section that matters most is "What this means for you."** Everything else can be
reconstructed from `git log`. That part cannot.

For "what is true right now" rather than "what changed", read `STATE.md` instead.

<!-- PREPEND NEW ENTRIES DIRECTLY BELOW THIS LINE -->

## 2026-07-30 — Travis (second session)

**TL;DR:** Storage is no longer the weak link. Attempt videos and their rendered frames are
scoped to the owning user, and no client can write to either bucket at all. Issue #3 is closed.
The first two items below change behaviour you may be relying on.

**What changed**

- `supabase/migrations/0004_storage_access_scoping.sql` is written and applied. It replaces all
  three policies from `0002`. Reads resolve an object path back to its owning row and reuse
  `0003`'s `can_read_clip`, so the reference-vs-owner rule is written in one place instead of
  two. Scope grew past the issue as filed: `rendered-frames` had the identical hole, and the
  `attempt/` INSERT policy let any signed-in client write anywhere under that prefix.
- Client writes to storage are gone entirely — dropped, not scoped. Under RLS an absent policy
  denies, which is the same call `0003` made for the four tables. Every write in the system,
  row or object, now goes through the service key. One rule, no exceptions.
- `scripts/test/rlsIsolation.test.ts` grew six storage assertions and now covers both buckets.
  It uploads real objects and asserts on returned bytes, not just error codes.
- `paths.ts` and `docs/ARCHITECTURE.md` both still claimed the `attempt/` prefix was
  anon-writable. Corrected. If you had either of those in your head, that is the bit to drop.

**What this means for you**

1. **Anything reading storage on the publishable key now needs a signed-in user, and only sees
   its own attempts.** Same shape as the row-level change last session: zero results is correct
   behaviour, not a bug.
2. **You cannot upload to either bucket from a client key any more.** Use the service key
   (`scripts/` already does) or a signed upload URL minted with it. Nothing in `scripts/` needed
   changing, because the service key carries BYPASSRLS.
3. **`npm test --workspace scripts` is now 12 tests and uploads real objects.** The "don't run
   it at the same time as me" warning from last session still stands, and now applies to bucket
   contents too — the sweep deletes anything under a `rls-test-` folder in either bucket.
4. **`0002_storage_policies.sql`'s header is now false**, the same way `0001`'s became false
   last session. Read `0004`'s header instead. Applied migrations do not get edited.

**Worth knowing**

The tests were run **before** the migration and failed on exactly three assertions — B signed
and downloaded A's attempt video, B reached the rendered frame from A's extraction, and A
uploaded to an arbitrary `attempt/` path. That is issue #3 reproduced rather than assumed.

One assumption turned out wrong in a useful direction: overwriting another user's existing
object was *already* denied, because Supabase treats an upsert over an existing object as an
UPDATE on `storage.objects` and `0002` defined no UPDATE policy. The reachable hole was
creating new objects, not overwriting them. The assertion stays in place either way.

**Verified this session**

- `npm test --workspace scripts` → 12 passing, against the live database
- `npm test --workspace pipeline` → 101 passing, 13 files
- `npm test --workspace supabase-client` → 7 passing
- `npx tsc --noEmit` clean in all three workspaces
- `npm run check-state --workspace scripts` → ok

**Still open**

- Whether `0001` matches the live schema is still unverified. The three `storage.objects`
  policies are now directly measured; the rest of `0001` is not.
- Migrations are still pasted into Studio by hand (#5, deferred alongside CI).

## 2026-07-30 — Travis

**TL;DR:** RLS policies are live on all four tables. The anon key now reads nothing unless
someone is signed in, and a signed-in user sees only their own attempts. There is a new test
that proves this against the real database. Three things below need action from you before
you next run anything in `scripts/`.

**What changed**

- `supabase/migrations/0003_rls_policies.sql` is written and applied. SELECT-only policies for
  `authenticated`. There are no write policies at all, which is deliberate: under RLS an absent
  policy denies, so client writes are impossible by construction rather than by a rule someone
  has to remember. Every insert still goes through server-side tooling on the secret key.
- New test lane in `scripts/`. `npm test --workspace scripts` runs `rlsIsolation.test.ts`,
  which creates two real auth users, signs both in, and checks each can only see its own rows.
  Six assertions, all passing.
- New probe: `npm run audit-rls --workspace scripts` reports what the publishable key can read
  versus what the secret key can read.
- `supabase-client` now accepts `SUPABASE_PUBLISHABLE_KEY` as well as the legacy
  `SUPABASE_ANON_KEY`, and has its own small test suite for key resolution.
- CI is switched off for now. `.github/workflows/ci.yml` is still there;
  `gh workflow enable CI` brings it back. We are prioritising MVP speed.
- All seven ADRs are Accepted, including 0003 (laterality) and 0005 (canonicalization), so
  **#9 and #10 are unblocked**.

**What this means for you**

1. **Add `SUPABASE_PUBLISHABLE_KEY` to your `scripts/.env`.** Supabase dashboard, Project
   Settings, API Keys, the publishable one. Without it the new tests fail immediately. Your
   `SUPABASE_SECRET_KEY` is unchanged and everything else in `scripts/` works exactly as
   before, because the secret key bypasses RLS entirely.
2. **Do not run `npm test --workspace scripts` at the same time as me.** Its cleanup deletes
   anything with the `rls-test-` prefix. If our runs overlap, my cleanup can delete your
   in-flight fixtures. It cannot touch real data, the filters are anchored to that prefix. It
   will just fail your run in a confusing way.
3. **If you point anything at the anon/publishable key, expect zero rows.** That is correct
   behaviour now, not a bug. You need a signed-in user. This is exactly the failure mode that
   would have looked like a data bug once the app existed, which is why it was worth doing
   before the app exists.
4. **`0001_schema.sql`'s header comment is now false.** It still says RLS is intentionally left
   disabled on these tables. It is not. I did not edit it, because we do not edit applied
   migrations. Read `0003_rls_policies.sql`'s header instead.
5. **Storage is now the weak link.** `0002_storage_policies.sql` still lets any signed-in user
   read the entire `video-clips` bucket, so a row can be hidden while its video stays
   downloadable. That is issue #3, and I left a comment on it: `paths.ts` builds
   `<skill>/<role>/<filename>` with no user segment, so #3 cannot be fixed by writing a
   smarter policy. It needs a user segment in the path, or signed URLs for everything.

**Verified this session**

- `npm test --workspace scripts` → 6 passing, against the live database
- `npm test --workspace pipeline` → 101 passing, 13 files
- `npm test --workspace supabase-client` → 7 passing
- `npx tsc --noEmit` clean in all three workspaces
- `npm run check-state --workspace scripts` → ok
- The audit probe measured the publishable key reading 0 rows from all four tables while the
  secret key sees them

**Process change, same day: we are done with pull requests**

- **Work goes straight to `main` now.** No feature branches required, no PRs. ADR
  `0008-commit-directly-to-main.md` records it; ADR 0007 is amended to point at it.
- **`Closes #N` moves into the commit message.** GitHub honours the closing keyword from a
  commit pushed to the default branch exactly as it did from a PR, so issues still close
  themselves and the board still matches reality. Nothing about Issues changes.
- **Two things this makes load-bearing, since CI is also off.** There is now no review and no
  automated check anywhere:
  1. `npm test --workspace pipeline` before every push.
  2. `npm run check-state --workspace scripts` before every push — this is what catches
     conflict markers, which the old repo committed four separate times.
- **`SESSION-NOTES.md` is now the only handoff channel.** We used to have two: a PR description
  per unit of work, and this file per session. One is gone. If an entry does not get written,
  you can only find out what I did by reading diffs.

**Still open**

- The RLS work above is now merged to `main` (it went through PR #34 before this change).
- Whether `0001` and `0002` actually match the live schema is still unverified. Only RLS state
  on the four tables was measured directly.
- Migrations are still pasted into Studio by hand. That is #5, deferred alongside CI.
- Next up is **#9, kinematic laterality**, which is your area. It is unblocked and testable
  against the `real-clip-free-throw-back` fixture that the current heuristic gets wrong.

## 2026-07-29 — Travis

**TL;DR:** No code changes. Planned the v2 production architecture, reviewed everything
in this repo, and set up the docs we use to stay in sync. Four things in the current code
need attention before the app can exist, one of them is in your area.

**What changed**

- This repo is now the home for all new code. The old hackathon repo (`projects/shazam`)
  is archived and read-only. We still read it for prior art, nothing else.
- Added `CLAUDE.md`, `STATE.md`, this file, `docs/decisions/`, and `scripts/checkState.ts`.
  No source code touched.
- Locked the v2 architecture. Full detail in `docs/decisions/`, short version below.

**The architecture, short version**

- Pose extraction moves to the server. The app never runs MediaPipe. That kills the v1
  setup where the phone needed a laptop on the same wifi to analyze anything.
- Because of that, the app becomes a thin client: record, upload, subscribe, render.
- Two job queues (Postgres-backed, pgmq) and two workers. One does mocap, one does the
  Claude call. They have very different runtimes, so they scale separately.
- Results reach the phone through Supabase Realtime, not through a queue return path.
- One new Python service, and only one: the pose extractor. Everything else stays
  TypeScript, including the API, so it can reuse your `supabase-client`.
- Real accounts from day 1 (Supabase Auth), RLS enforced.
- Reference videos are AI-generated for the MVP, gated by validation before they can
  become a tolerance band.

**What this means for you**

1. **Your schema is being kept as-is.** `video_clips` / `pose_extractions` /
   `reference_bands` / `attempt_evaluations` is the design we are building on. Append-only
   `pose_extractions` and `previous_evaluation_id` are doing real work in the plan.
2. **`pickShootingSide` is going to change, and it touches the band pooling you just
   simplified.** Detail below. Worth talking through before I open a PR, since retiring
   angle groups was a deliberate call on your side.
3. **The extraction path moves off headless Chromium.** `scripts/extract.html` and the
   Playwright driver stay for local tooling. Production extraction becomes MediaPipe's
   Python binding, in its own small service. Nothing you wrote gets deleted.
4. **Storage policies need a rewrite before the app ships.** Detail below.
5. **The API service will be TypeScript, not FastAPI.** Only so it can import
   `supabase-client` directly instead of us maintaining a second data layer for the same
   four tables.

**The `pickShootingSide` issue, since it is yours**

- It picks the working arm by average wrist visibility. Your own `PIPELINE.md` §4 says
  this is roughly a coin flip on back-view clips.
- Four of the six metrics are arm metrics. A wrong pick measures the guide arm, which
  does not extend and does not follow through. It is not noisy data, it is a different
  motion.
- This existed in v1 too. The difference is that v1 bucketed reference clips by camera
  angle, so a bad back-view clip only polluted the `back` band. Now that all clips pool
  into one band per skill, one mis-sided clip corrupts the only band there is.
- Proposed fix is to stop using visibility and use motion instead: the working limb is
  the one whose wrist travels highest, or whose elbow extends most at release. That works
  from any camera angle.
- It also has to generalize past basketball. Soccer's working limb is a leg. A squat has
  no dominant limb at all, and there the left/right asymmetry is the thing you want to
  measure. So it becomes a per-skill declared "laterality model" rather than a
  shooting-side function.
- **Your pooling decision stays.** The goal is to make it correct rather than just
  simpler. If you would rather fix `pickShootingSide` in place and keep it narrow, say so.

**Heads-up**

- **RLS is on for all four tables, and there are no table policies yet.** Postgres denies
  everything by default once RLS is on. Nothing is broken today only because every current
  caller is `scripts/` using the service-role key, which bypasses RLS. The moment the app
  uses the anon key, every query returns zero rows and it will look like a data bug rather
  than a permissions one.
- **`0002_storage_policies.sql` grants read on the entire `video-clips` bucket to anyone
  logged in.** Once we have real accounts that means any user can read any other user's
  attempt videos. This is people's bodies on camera. It is the first thing I want to fix.
- **Expo Go is not usable and is not in the plan.** Expo Go for SDK 55 sat unapproved in
  Apple's App Store review from around January to at least May 2026. We use EAS development
  builds instead. Day-to-day iteration is the same (JS still hot-reloads from Metro), we
  just each need one build per device up front.
- **Migrations still get pasted into Studio by hand.** In v1 that left 3 of 8 migrations
  written but never applied, and the resulting bugs looked like logic bugs. Moving this to
  CI is in Phase 0b.

**Verified this session**

- `npm install` clean at repo root, 0 vulnerabilities.
- `npm test --workspace pipeline` → **101 tests, 13 files, all passing**.
- `npx tsc --noEmit` clean in all three workspaces.
- Could not verify anything Supabase-side. There is no `scripts/.env` on my machine yet,
  so the RLS and policy state above is from what you told me, not something I confirmed.

**Still open**

- **The whole backlog is now GitHub Issues — 32 of them.** 25 in the `v1` milestone, 1 in
  `v1.5`, 6 in `v2`. Every one has context, scope, and acceptance criteria, and links to the
  ADR behind it where there is one. Filter with `gh issue list --milestone v1` or by
  `phase:0b-foundations` … `phase:5-ship` to see the sequence.
- **Start here:** #2 (RLS table policies) and #3 (unscoped `video-clips` read policy). Both are
  security, both block the app.
- Issues labeled `needs-human` are blocked on something only a person can do — Apple account,
  CI secrets, a dashboard click. Right now: #5 (migrations into CI), #8 (dev builds), #26
  (TestFlight).
- **Put `Closes #N` in every PR description.** That is the whole link between a PR and its task;
  without it the issue stays open after the work merges.
- Open question for you: TypeScript API and the laterality change (items 2 and 5 above).
  #9 is blocked on your sign-off on ADR 0003.
- `docs/design/README.md` has all three v2 diagrams as Mermaid, which GitHub renders inline.
  **Decided: Mermaid is the source, no committed images.** A PNG is opaque to review and can
  drift from reality without any diff saying so. If you want to edit one visually, paste it
  into draw.io (`Arrange → Insert → Advanced → Mermaid`) and bring the change back as Mermaid.

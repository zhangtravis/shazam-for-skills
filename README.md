# shazam-for-skills

Record a video of someone attempting a physical skill; a pose model tracks
their joints, and the pipeline compares the measured form against a
gold-standard reference, frame by frame.

**Current scope: pipeline, coaching, data layer, a real API/worker pair, and
a first Expo app — minus auth.** See `docs/ARCHITECTURE.md` for what's here
and `docs/decisions/0010-api-workers-interim-scope.md` for exactly what's
real vs. a named interim stand-in.

## Start here

1. `docs/ARCHITECTURE.md` - repo layout, the two pipeline entrypoints, the
   Supabase data model, known limitations.
2. `docs/PIPELINE.md` - the implementation guide for the pose-analysis math
   itself (phase detection, tolerance bands, DTW, robustness gates) - read
   before touching any stage's logic. Written skill-agnostically: §0 is the
   five things a skill declares, §1-§13 are the mechanics, and
   `basketball-free-throw` (the only skill implemented today) is the worked
   example throughout.
3. `pipeline/src/index.ts` - start reading code here.
4. `docs/GENERATING-REFERENCE-CLIPS.md` - the human loop: how to generate
   reference clips in Google Flow, where to put them, and the accept/reject
   checklist. Read it before generating anything, because with ADR 0011's
   gates dropped your own eyes are the only quality check that exists.
5. `content/skills.json` - per-skill declarations, including each metric's
   tolerance-band width (`metricTolerances`: `tolerance`/`ceiling`/`min`/`max`
   per metric) - see `docs/PIPELINE.md` §7 for how those feed the aggregation
   math.

## Setup

```
npm install                            # from repo root - hoists deps for all workspaces
cp scripts/.env.example scripts/.env   # fill in SUPABASE_URL / SUPABASE_SECRET_KEY
npm test --workspace pipeline          # pipeline unit tests, no network/Supabase needed

# Pose extraction is Python (ADR 0002) - every extraction path needs this:
cd extractor && uv venv --python 3.12 && uv pip install -e ".[dev]" && cd ..
npm run fetch-model --workspace scripts   # 9MB pose model, gitignored
```

MediaPipe has no Python 3.13 wheels yet; `extractor/pyproject.toml` pins the
ceiling so a wrong version fails at venv creation rather than several steps
later. Without this venv every extraction command exits with the setup
instructions above.

There is no CI to catch a mistake for you: the GitHub Actions workflow is
disabled while we build the MVP (see `CLAUDE.md` § CI/CD), so run the test
command above yourself before pushing.

Apply the SQL in `supabase/migrations/` (in numeric order, each one once) via
the Supabase Studio SQL editor before running anything that touches the
database - this project has no CLI/database-credential access configured by
default, so migrations are applied by hand, not via `supabase db push`.

**Do not re-run an earlier migration to "make sure" it applied.** Several are
written to be re-runnable (`drop policy if exists` + `create policy`), which
makes replaying one look harmless, and it is not: replaying
`0002_storage_policies.sql` recreates blanket `anon` read grants that
`0004`/`0008` exist to remove, silently re-opening public read on both storage
buckets. RLS policies are PERMISSIVE and OR together, so a later migration
cannot restrict what an earlier one grants - it can only drop it. This
happened once already (issue #3). To check what is actually live, query
`pg_policies` rather than replaying SQL, and verify with
`npm test --workspace scripts -- test/rlsIsolation.test.ts` (needs
`SUPABASE_PUBLISHABLE_KEY` in `scripts/.env`; run it through npm, since
`dotenv` resolves `.env` from the working directory).

To run the real pipeline against reference clips (needs `ffmpeg`/`ffprobe`
on PATH, the extractor venv above, `.env` filled in, and the migrations
applied):

```
cd scripts
# put curated reference clips (e.g. free-throw-back.mp4) in scripts/downloads/ first
npm run seed-references
npm run extract-references
npm run render-frames
npm run analyze-attempt -- --dry-run
```

No static server is needed any more - extraction reads clips off disk
through `scripts/pythonExtraction.ts`, the single entrypoint both reference
clips and user attempts go through (#38).

For **generated** reference clips, prefer `npm run ingest-references`: it
reads `scripts/reference-inbox/<skill>/`, and rebuilds the band from
`source='synthetic'` clips only. `extract-references` pools every reference
clip regardless of provenance, including pre-`0007` footage ADR 0011 says
cannot define correct form.

> **Any stored `reference_bands` row predating the #41 fix is stale.** Phase
> detection's smoothing window widened from 5 to 9 frames
> (`pipeline/src/keyEvents.ts`), which moves `setup`/`dip` frame indices and so
> the metrics read at them. Re-derive with
> `npm run rebuild-band --workspace scripts [skill]` — no re-ingest needed.

To run the app against a real local backend (needs the reference clips above already seeded,
plus `0005_attempt_processing_status.sql` and `0006_queues.sql` applied - see that second
file's header for a manual dashboard step it needs first):

```
npm run start --workspace api                 # terminal 1
npm run mocap-worker --workspace workers       # terminal 2
npm run coach-worker --workspace workers       # terminal 3
cd app && cp .env.example .env                 # fill in EXPO_PUBLIC_API_URL
npx expo start --web                           # or --ios / --android for a device on the same LAN
```

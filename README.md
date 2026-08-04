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
```

There is no CI to catch a mistake for you: the GitHub Actions workflow is
disabled while we build the MVP (see `CLAUDE.md` § CI/CD), so run the test
command above yourself before pushing.

Apply the SQL in `supabase/migrations/` (in numeric order) via the Supabase
Studio SQL editor before running anything that touches the database - this
project has no CLI/database-credential access configured, so migrations are
applied by hand, not via `supabase db push`.

To run the real pipeline against reference clips (needs `ffmpeg`/`ffprobe`
on PATH, `.env` filled in, and the migrations above applied):

```
cd scripts
npm run server &                  # keep running in another terminal
# put curated reference clips (e.g. free-throw-back.mp4) in scripts/downloads/ first
npm run seed-references
npm run extract-references
npm run render-frames
npm run analyze-attempt -- --dry-run
```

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

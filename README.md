# shazam-for-skills

Record a video of someone attempting a physical skill; a pose model tracks
their joints, and the pipeline compares the measured form against a
gold-standard reference, frame by frame.

**Current scope: the CV/motion-capture pipeline and the Supabase data
layer.** See `docs/ARCHITECTURE.md` for what's here, what's deferred (a
client app, a real LLM coaching call), and why.

## Start here

1. `docs/ARCHITECTURE.md` - repo layout, the two pipeline entrypoints, the
   Supabase data model, known limitations.
2. `docs/PIPELINE.md` - the implementation guide for the pose-analysis math
   itself (phase detection, tolerance bands, DTW, robustness gates) - read
   before touching any stage's logic.
3. `pipeline/src/index.ts` - start reading code here.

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

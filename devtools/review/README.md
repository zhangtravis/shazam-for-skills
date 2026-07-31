# review

A local web UI for browsing what the pipeline and `coach` have actually
produced, for human QA - not a testing framework, not part of the product.
Built to answer one question quickly: does this reference clip's extraction
look right, and does this attempt's diff + coaching feedback look right?

Two tabs:

- **Reference clips** - every reference clip for a skill, its resolved
  side/fps/yaw, its six metrics, and its four key-frame stills (no flaw
  callout - a reference has nothing to flag).
- **Attempts** - every attempt for a skill, newest first. Selecting one
  shows the source video, its four key-frame stills (with the real
  flaw-callout circle coach picked), the full measured diff against the
  reference band color-coded in/out-of-band, and the coaching text itself -
  per-phase feedback, overall summary, drills, and the progress note when
  one exists.

## Running it

Needs `SUPABASE_URL`/`SUPABASE_SECRET_KEY` in `scripts/.env` (this tool
reads that file directly rather than keeping its own copy of the same
credentials).

```
npm run start --workspace devtools-review
```

Then open `http://localhost:4500` (override with `REVIEW_PORT`).

## How it works

`server.ts` is a small Node HTTP server - no framework, no build step -
serving a static vanilla-JS page (`public/`) plus a handful of JSON
endpoints backed directly by `SupabaseStore('service')`. It reads with the
service-role key (bypasses RLS, same as every other `scripts/` tool) and
mints short-lived signed URLs per request for video/stills, so it works
against private buckets without needing a signed-in user.

This is read-only. It never writes to Supabase - use the `scripts/` CLI
tools (`extract-references`, `analyze-attempt`, ...) to produce the data
this tool displays.

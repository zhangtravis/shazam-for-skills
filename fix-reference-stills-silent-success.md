# Task: `render-frames` reports success when it renders nothing

**For:** a Claude session starting cold on this repo.
**Read first:** `CLAUDE.md`, then `STATE.md`. This task is small and self-contained — do not
start the session-start ritual for a larger piece of work.

## The defect

`scripts/renderExtractionStills.ts` skips any reference clip whose video is not on disk, then
prints a success line and exits **0**. Observed for real on 2026-09-09, immediately after the
issue #44 work:

```
$ npm run render-frames --workspace scripts -- basketball-free-throw
skip free-throw-20260809-3c8740: downloads/free-throw-20260809-3c8740.mp4 missing - run "npm run download-references" first
skip free-throw-20260803-c781be: downloads/free-throw-20260803-c781be.mp4 missing - run "npm run download-references" first
... 9 more identical skips ...

Done. Reference stills cached in the rendered-frames bucket.

$ echo $?
0
```

Eleven of eleven clips skipped. Zero stills rendered. Zero uploaded. Exit 0, and a final line
that says the opposite of what happened.

## Why it is worth fixing

The caller cannot tell success from total failure without reading every line of output. Exit 0
plus `Done.` is exactly what gets summarised as "ran it, it said Done" in a handoff note — and
this script's output is the *only* signal, because it uploads to Supabase Storage rather than
writing anything locally that a later step would trip over.

It matters specifically now: ADR 0018 changed the overlay draw order, so cached reference stills
must be re-rendered or a device comparison shows a difference that is not a defect. A re-render
that silently does nothing leaves that trap armed while reporting that it was disarmed.

## Where it is

`scripts/renderExtractionStills.ts` — 70 lines.

- `:41` and `:45` — the two `console.warn` skip paths (missing video; no `shooting_side`).
- `:64` — `console.log('\nDone. Reference stills cached in the rendered-frames bucket.')`, reached
  unconditionally.
- `:67-69` — `main().catch(...)` with `process.exit(1)`; only a thrown error exits non-zero.

## What to change

Count what actually happened, then report and exit accordingly:

1. Track rendered and skipped extractions in the loop at `:37`.
2. Replace the unconditional `Done.` at `:64` with a summary naming both numbers, e.g.
   `Rendered 11 extraction(s), skipped 0.`
3. **Exit non-zero when nothing was rendered and at least one clip was skipped.** That is the
   real bug: a run that accomplished nothing must not look like a run that succeeded.
4. Decide and state in your report: should a *partial* skip (some rendered, some not) also exit
   non-zero? Argue it either way, but say which you chose and why. My view is no — a partial run
   is legitimate when only one skill's clips are present locally — but the summary line must make
   the skip count impossible to miss.
5. If `extractions.length === 0`, the script already throws at `:35`. Leave that alone.

Check whether `scripts/downloadReferenceClips.ts` has the same shape — it logs
`No reference video_clips rows for skill "..." - nothing to download.` at `:17` and appears to
exit 0 after. If it does, fix it the same way and say so.

## How to verify

There is no test suite for `scripts/*.ts` entry points, so prove it by running it.

1. **Prove the current behaviour first.** Move one reference video aside
   (`mv scripts/downloads/free-throw-right.mp4 /tmp/`), run the command, and record that it exits
   0 with a skip line. Do not skip this step — it is the evidence the fix is needed.
2. Apply the fix.
3. **Re-run with that file still missing.** Expect a non-zero exit only if *everything* skipped;
   with one file missing you should see a partial summary. Move all the videos aside to prove the
   zero-rendered case exits non-zero.
4. Restore every video you moved. Confirm with
   `ls scripts/downloads/*.mp4 | wc -l` → **11** for basketball.
5. Run the real thing and confirm the counts match the last known-good run:
   - `npm run render-frames --workspace scripts -- basketball-free-throw` → 44 uploads (11 clips × 4 phases)
   - `npm run render-frames --workspace scripts -- golf-iron-swing` → 20 uploads (5 clips × 4 phases)
   - 0 skips in both

Re-rendering is idempotent — it upserts to the same `rendered-frames` paths — so running it again
is safe and costs nothing but time.

## Constraints

- `npm test --workspace pipeline` and `npm run check-state --workspace scripts` are the only gates
  that exist; CI is disabled. Both must pass.
- Work lands on `main` directly (ADR 0008). No branch, no PR.
- **Travis commits and pushes himself.** Stage your changes and propose a message; do not run
  `git commit` or `git push`.
- Do not touch `scripts/renderAnnotatedFrame.ts`, `scripts/renderKeyFrameStills.ts`, or anything
  under `pipeline/` — the rendering itself is correct and was reviewed at length under issue #44.
  This task is about the script's *reporting*, nothing else.
- Running this script uploads to the live Supabase project. That is expected and idempotent, but
  do not point it at anything else.

## Context you may want

- `docs/decisions/0018-on-device-overlay-rendering.md` — why the draw order changed and why cached
  reference stills need re-rendering.
- `STATE.md` records the last good run's counts under "Works today".
- Reference stills are rendered **once at ingestion** and cached forever; nothing re-renders them
  automatically. That is by design, and it is why this script's honesty matters.

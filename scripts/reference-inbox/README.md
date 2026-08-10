# reference-inbox

Drop newly generated reference clips here, one folder per skill:

```
scripts/reference-inbox/basketball-free-throw/
    flow-2026-08-02-a.mp4
    flow-2026-08-02-a.txt     <- same basename, holds the prompt + cohort
```

`npm run ingest-references-ios <skillId>` (production, on-device extraction - ADR 0015) or
`npm run ingest-references <skillId>` (deprecated, Python) uploads each clip, extracts poses,
re-derives the skill's tolerance band, and moves the processed files to
`scripts/reference-archive/`.

Contents are gitignored — the durable home is Supabase (mp4 in the `video-clips` bucket,
prompt in `video_clips.generation`).

**Prompts, Flow settings, and the accept/reject checklist:
[`docs/GENERATING-REFERENCE-CLIPS.md`](../../docs/GENERATING-REFERENCE-CLIPS.md)**

Do **not** put clips in `scripts/downloads/`. That folder is read by both
`seedReferenceClips.ts` and `analyzeAttempt.ts`, which is how a clip became both a reference
and an attempt graded against itself — see issue #39.

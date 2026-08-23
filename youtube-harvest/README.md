# youtube-harvest

A pinned, isolated home for the `yt-dlp` binary - nothing else. All the actual logic (search,
download, manifest-writing) lives in `scripts/harvestYoutubeClips.ts`, which shells out to
`.venv/bin/yt-dlp` the same way `scripts/pythonExtraction.ts` shells out to `extractor/.venv/bin/python`.
This is stage 1 (SEARCH/DOWNLOAD) of [issue #36](https://github.com/zhangtravis/shazam-for-skills/issues/36)'s
reference-clip harvest pipeline - not the whole thing. Stages 2-5 (scene segmentation, low-fps
MediaPipe scoring, automatic candidate selection) are still open; #36 itself says stage 5 ("which
clips are gold standard") has no oracle yet.

No custom Python is written here on purpose - `yt-dlp` is a complete CLI on its own, and adding
a second from-scratch Python service alongside `extractor/` would cost a second dependency story
for no benefit ([ADR 0002](../docs/decisions/0002-python-only-for-the-extractor.md) already
weighs that tradeoff for the extractor itself). If this pipeline grows stages 2-4 for real,
they're TypeScript/ffmpeg/MediaPipe-JS work in `scripts/`, not more Python here.

## Setup

```bash
cd youtube-harvest
uv venv --python 3.12
uv pip install -e .
```

`.venv/` is gitignored, same as `extractor/.venv/` - what's committed is `pyproject.toml` (the
pinned dependency) and this README, not the environment itself. Re-running the two commands
above reproduces it byte-for-byte-equivalent on any machine with `uv`.

ffmpeg/ffprobe are required (yt-dlp shells out to them to mux video+audio into one mp4) and are
already a repo-wide dependency - `scripts/probeVideo.ts` uses `ffprobe` today. `brew install
ffmpeg` if they're not already on your machine.

## Use

Always through `npm run harvest-youtube --workspace scripts -- <args>` (the `--` matters - npm
eats anything before it). See the usage comment at the top of `scripts/harvestYoutubeClips.ts`
for the exact flags. Output lands in `scripts/harvest-inbox/<label>/` - gitignored, and
deliberately **not** `scripts/reference-inbox/`. Nothing yt-dlp finds is curated. Watch a clip
before you trust it, exactly like the existing rule for Flow-generated clips
(`docs/GENERATING-REFERENCE-CLIPS.md`): only hand-move the ones that are actually good tennis
serve footage into `scripts/reference-inbox/tennis-serve/` (once that skill exists - see #22),
then run `npm run ingest-references-ios` as normal.

## Known cosmetic warning

yt-dlp prints `No supported JavaScript runtime could be found` even with `deno` installed and on
`PATH` - downloads still succeed. Pass `--js-runtimes deno` to `yt-dlp` directly (not yet wired
into `harvestYoutubeClips.ts`) if this ever stops being cosmetic.

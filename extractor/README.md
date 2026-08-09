# extractor

**Deprecated for production as of [ADR 0015](../docs/decisions/0015-on-device-ios-extraction.md)
— kept for Travis / comparison experiments, not the production path.** Both extraction jobs
(reference clips and user attempts) now run on-device via the official MediaPipe iOS SDK
(`app/modules/pose-extractor/`, `mac-reference-harness/`) so the exact same implementation
processes reference footage (Mac, iOS Simulator) and user attempts (iPhone) — this Python service
can no longer make that claim once a second, iOS-native implementation exists alongside it. Fully
functional, not removed: `scripts/analyzeAttempt.ts --dry-run` and friends still work against it
for local experiments. Do not point new production code at this.

Video in, pose landmarks out. The only Python in this repo — see
[ADR 0002](../docs/decisions/0002-python-only-for-the-extractor.md).

It serves **both** extraction jobs from one code path, reference clips and user
attempts ([#38](https://github.com/zhangtravis/shazam-for-skills/issues/38),
`docs/ARCHITECTURE.md` § "One extraction runtime"). Two extractors would mean
every tolerance band is calibrated to an instrument that does not measure the
user.

## Setup

```bash
uv venv --python 3.12          # from this directory
uv pip install -e ".[dev]"
npm run fetch-model --workspace scripts   # 9MB, gitignored, from the repo root
```

MediaPipe has no wheels for Python 3.13 yet; `pyproject.toml` pins the ceiling
so that fails at venv creation rather than several steps later.

## Use

```bash
.venv/bin/python extract_poses.py clip.mp4                  # JSON on stdout
.venv/bin/python extract_poses.py clip.mp4 --out out.json   # path on stdout
```

Diagnostics go to **stderr**, JSON to **stdout**. Prefer `--out` from a Node
caller: a 4K attempt clip serializes to several MB, and `execFile` truncates at
a 1MB stdout buffer *and reports success*.

## Output

Identical to `scripts/extract.html`'s `window.extractLandmarks`, so
`pipeline/`'s `FrameLandmarks[]` consumers need no change:

```json
{ "width": 1280, "height": 720, "fps": 30.0, "frameCount": 240,
  "results": [ { "frameIdx": 0, "timestampMs": 0, "detected": true,
                 "image": [[x, y, z, visibility], ...],
                 "world": [[x, y, z], ...] } ] }
```

An undetected frame carries `detected: false` and **no landmark keys at all** —
not nulls, not empty lists. Frames are contiguous: `pipeline/` indexes phases by
position, so a gap silently reassigns every later frame's identity.

## Tests

```bash
.venv/bin/pytest
```

None of them need footage with a person in it. They cover the JSON contract,
frame contiguity, JS-compatible timestamp rounding, and the no-person case.

**Accuracy is not tested here.** That belongs to
[#12](https://github.com/zhangtravis/shazam-for-skills/issues/12): compare the
six `ContractMetrics` this extractor produces against the browser harness's on
`pipeline/test/fixtures/real-clip-*.json`, expressed as a fraction of each
metric's tolerance-band width. Landmark deltas are the wrong unit — what matters
is whether a difference can move `diffMetric`'s in-band verdict.

## Known gap

No ffmpeg normalization yet (720p, rotation metadata, constant frame rate).
Until that lands, this extractor and the browser one can sample **different
instants** on variable-frame-rate iPhone footage — the largest expected source
of divergence between them, and not a numerical one. See #12.

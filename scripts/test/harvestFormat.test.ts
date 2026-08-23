import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';

import { YT_DLP_FORMAT_SELECTOR, isDeviceDecodable } from '../harvestFormat';

const execFileAsync = promisify(execFile);

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.join(HERE, '..', '..');
const YT_DLP = path.join(REPO_ROOT, 'youtube-harvest', '.venv', 'bin', 'yt-dlp');

// Real YouTube format metadata (video EmLyMDyCbto), trimmed to the fields yt-dlp needs to
// resolve a format and with the media URLs replaced by unreachable placeholders. It is real
// because the whole point is that YouTube's ACTUAL format table offers av01 and avc1 side by
// side, with av01 ranking higher - a hand-written fixture would just encode that assumption
// instead of testing it. See CLAUDE.md: a real-clip assertion beats a synthetic one.
const FIXTURE = path.join(HERE, 'fixtures', 'youtube-formats-EmLyMDyCbto.info.json');

// The exact selector as it shipped in 9270ea9, kept verbatim so the regression stays pinned:
// if someone drops the vcodec predicate, the first test below goes red.
const SELECTOR_BEFORE_FIX = 'bv*[ext=mp4][height<=720]+ba[ext=m4a]/b[ext=mp4][height<=720]/b';

/** Ask yt-dlp which format a selector resolves to, using only the local fixture - no network.
 *  --simulate means nothing is downloaded; --load-info-json means nothing is fetched. */
async function resolveFormat(selector: string): Promise<string> {
  const { stdout } = await execFileAsync(YT_DLP, [
    '--load-info-json', FIXTURE,
    '--simulate',
    '--no-warnings',
    '-f', selector,
    '--print', '%(vcodec)s',
  ]);
  return stdout.trim().split('\n').pop() ?? '';
}

// yt-dlp lives in a venv a fresh clone has not built yet (youtube-harvest/README.md). Skipping
// is honest; asserting against a missing binary would just be a confusing ENOENT.
const describeIfVenv = fs.existsSync(YT_DLP) ? describe : describe.skip;

describeIfVenv('yt-dlp format selection', () => {
  it('resolves to an H.264 stream, which AVFoundation can decode on-device', async () => {
    const vcodec = await resolveFormat(YT_DLP_FORMAT_SELECTOR);
    expect(vcodec.startsWith('avc1')).toBe(true);
  }, 20_000);

  it('would have resolved to AV1 without the vcodec predicate - the bug this pins', async () => {
    const vcodec = await resolveFormat(SELECTOR_BEFORE_FIX);
    // Not an aspiration, an observation: `ext=mp4` constrains the container only, and YouTube's
    // av01 renditions are smaller at equal height so yt-dlp ranks them first.
    expect(vcodec.startsWith('av01')).toBe(true);
  }, 20_000);

  it('honours the height cap while preferring H.264', async () => {
    const { stdout } = await execFileAsync(YT_DLP, [
      '--load-info-json', FIXTURE,
      '--simulate',
      '--no-warnings',
      '-f', YT_DLP_FORMAT_SELECTOR,
      '--print', '%(height)s',
    ]);
    const height = Number(stdout.trim().split('\n').pop());
    expect(height).toBeLessThanOrEqual(720);
  }, 20_000);
});

describe('isDeviceDecodable', () => {
  it('accepts H.264, whatever profile suffix yt-dlp appends', () => {
    expect(isDeviceDecodable('avc1.64001F')).toBe(true);
    expect(isDeviceDecodable('avc1.4d401e')).toBe(true);
  });

  it('rejects the codecs that motivated the fix', () => {
    expect(isDeviceDecodable('av01.0.05M.08')).toBe(false);
    expect(isDeviceDecodable('vp09.00.50.08')).toBe(false);
    expect(isDeviceDecodable('vp9')).toBe(false);
  });

  it('treats missing codec info as not decodable rather than assuming the happy case', () => {
    expect(isDeviceDecodable(null)).toBe(false);
    expect(isDeviceDecodable(undefined)).toBe(false);
    expect(isDeviceDecodable('none')).toBe(false);
  });
});

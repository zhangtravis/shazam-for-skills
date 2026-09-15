import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { diskLandmarksCache } from '../landmarksCache';

const ID = '11111111-2222-3333-4444-555555555555';
const dirs: string[] = [];
function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'landmarks-cache-'));
  dirs.push(dir);
  return dir;
}
afterEach(() => { for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true }); });

describe('diskLandmarksCache', () => {
  it('round-trips landmarks by extraction id, across cache instances', () => {
    const dir = tempDir();
    const landmarks = [{ frameIdx: 0, timestampMs: 0, detected: true, image: [[0.1, 0.2, 0, 1]], world: [[0, 0, 0]] }];
    diskLandmarksCache(dir).set(ID, landmarks as never);
    expect(diskLandmarksCache(dir).get(ID)).toEqual(landmarks);
  });

  it('misses cleanly for an id it has never seen', () => {
    expect(diskLandmarksCache(tempDir()).get(ID)).toBeUndefined();
  });

  // An interrupted write must cost a re-download, not a crash or bad data.
  it('treats a truncated file as a miss', () => {
    const dir = tempDir();
    fs.writeFileSync(path.join(dir, `${ID}.json`), '[{"frameIdx":');
    expect(diskLandmarksCache(dir).get(ID)).toBeUndefined();
  });

  it('refuses anything that is not an extraction id, so a value cannot pick the path', () => {
    expect(() => diskLandmarksCache(tempDir()).set('../../etc/passwd', [])).toThrow(/not an extraction id/);
  });
});

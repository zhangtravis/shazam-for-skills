import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { FrameLandmarks } from 'pipeline';
import type { LandmarksCache } from 'supabase-client';

const DEFAULT_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '.cache', 'landmarks');

/**
 * A `LandmarksCache` on local disk, one JSON file per extraction id.
 *
 * Landmarks never change after they are written, so there is nothing to
 * invalidate. Dev tooling (reanalyze, verify-reference-phases, band
 * rebuilds, devtools/review) re-read every reference clip's landmarks on
 * every run - ~0.9-3 MB each, straight out of the Supabase egress quota.
 * With this, each extraction downloads once per machine.
 *
 * Writes go through a temp file and a rename, so an interrupted run leaves no
 * truncated JSON behind; an unreadable file is treated as a miss.
 */
export function diskLandmarksCache(dir: string = DEFAULT_DIR): LandmarksCache {
  const fileFor = (id: string) => {
    if (!/^[0-9a-f-]{36}$/i.test(id)) throw new Error(`diskLandmarksCache: not an extraction id: ${id}`);
    return path.join(dir, `${id}.json`);
  };
  return {
    get(id) {
      try {
        return JSON.parse(fs.readFileSync(fileFor(id), 'utf8')) as FrameLandmarks[];
      } catch {
        return undefined;
      }
    },
    set(id, landmarks) {
      fs.mkdirSync(dir, { recursive: true });
      const target = fileFor(id);
      const temp = `${target}.${process.pid}.tmp`;
      fs.writeFileSync(temp, JSON.stringify(landmarks));
      fs.renameSync(temp, target);
    },
  };
}

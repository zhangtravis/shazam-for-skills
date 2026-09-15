// What is in Supabase Storage, and which of it any request can still reach.
// Shared by the usage report (supabaseUsage.ts) and the pruner
// (pruneStorage.ts), so the two can never disagree about what is dead.
//
// Reachability is derived from the same functions api/ signs with -
// `renderedFramePath` and `referencePresentation` - never re-described in
// SQL. A hand-written SQL rule once treated the reviewed tennis-forehand
// stills (`<extractionId>-review-v1/`) as orphans and deleted them from
// production (2026-09-15).
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Phases } from 'pipeline';
import { referencePresentation } from 'skill-registry';
import { RENDERED_FRAMES_BUCKET, VIDEO_CLIPS_BUCKET, renderedFramePath } from 'supabase-client';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** Read-only SQL through the Management API (`supabase db query --linked`),
 * the access scripts/hostingMigrations.ts already uses. */
export function queryLinked<T>(sql: string): T[] {
  const output = execFileSync('supabase', ['db', 'query', '--linked', '--output-format', 'json', sql], { cwd: ROOT, encoding: 'utf8' });
  return (JSON.parse(output) as { rows: T[] }).rows;
}

export interface StorageInventory {
  /** `frame` is the frame index a still was rendered from, when its uploader
   * recorded one (reference renders do; on-device attempt stills do not). */
  stills: Array<{ name: string; bytes: number; frame: string | null }>;
  videos: Array<{ name: string; bytes: number; hasClipRow: boolean }>;
  /** The newest extraction of every clip - the only one api/ ever serves. */
  servedExtractions: Array<{ id: string; skill: string; role: string; keyFrames: Phases | null }>;
}

const INVENTORY_SQL = `
select json_build_object(
  'stills', coalesce((select json_agg(json_build_object('name', name, 'bytes', (metadata->>'size')::bigint, 'frame', user_metadata->>'frame'))
    from storage.objects where bucket_id = '${RENDERED_FRAMES_BUCKET}'), '[]'::json),
  'videos', coalesce((select json_agg(json_build_object('name', o.name, 'bytes', (o.metadata->>'size')::bigint,
      'hasClipRow', exists (select 1 from public.video_clips c where c.storage_path = o.name)))
    from storage.objects o where o.bucket_id = '${VIDEO_CLIPS_BUCKET}'), '[]'::json),
  'servedExtractions', coalesce((select json_agg(json_build_object('id', e.id, 'skill', c.skill, 'role', c.role, 'keyFrames', e.key_frames))
    from (select distinct on (clip_id) id, clip_id, key_frames from public.pose_extractions order by clip_id, created_at desc) e
    join public.video_clips c on c.id = e.clip_id), '[]'::json)
) as inventory`;

export function loadStorageInventory(): StorageInventory {
  const inventory = queryLinked<{ inventory: StorageInventory }>(INVENTORY_SQL)[0]!.inventory;
  return {
    ...inventory,
    stills: inventory.stills.map((still) => ({ ...still, bytes: Number(still.bytes) })),
    videos: inventory.videos.map((video) => ({ ...video, bytes: Number(video.bytes) })),
  };
}

/** Every still path api/ can sign, built exactly as api/src/routes/attempts.ts builds them. */
export function servedStillPaths(servedExtractions: StorageInventory['servedExtractions']): Set<string> {
  const paths = new Set<string>();
  for (const { id, skill, keyFrames } of servedExtractions) {
    const { renderId, phases } = referencePresentation(id, keyFrames ?? {});
    for (const phase of Object.keys(phases)) paths.add(renderedFramePath(skill, renderId, phase));
  }
  return paths;
}

/**
 * Served reference stills that do not show their current key frame: rendered
 * before a re-analysis moved the frame, or before renders recorded one. The
 * app would draw the flaw ring from the new frame's landmarks over the old
 * frame's image (tennis backhand, 2026-09-15). Attempts are exempt: they are
 * never re-analysed, and their stills are drawn on-device from the same
 * analysis they are stored with.
 */
export function staleReferenceStills(inventory: StorageInventory): Array<{ name: string; renderedFrame: string | null; keyFrame: number }> {
  const expected = new Map<string, number>();
  for (const { id, skill, role, keyFrames } of inventory.servedExtractions) {
    if (role !== 'reference') continue;
    const { renderId, phases } = referencePresentation(id, keyFrames ?? {});
    for (const [phase, frame] of Object.entries(phases)) expected.set(renderedFramePath(skill, renderId, phase), frame);
  }
  return inventory.stills.flatMap(({ name, frame }) => {
    const keyFrame = expected.get(name);
    return keyFrame !== undefined && frame !== String(keyFrame) ? [{ name, renderedFrame: frame, keyFrame }] : [];
  });
}

export interface DeadObjects {
  /** Stills at a path api/ will never sign: a superseded extraction, a
   * replaced review render, a retired format, a deleted row. */
  stills: Array<{ name: string; bytes: number }>;
  /** Videos no video_clips row points at. */
  videos: Array<{ name: string; bytes: number }>;
  bytes: number;
}

export function deadObjects(inventory: StorageInventory): DeadObjects {
  const served = servedStillPaths(inventory.servedExtractions);
  const stills = inventory.stills.filter((still) => !served.has(still.name));
  const videos = inventory.videos.filter((video) => !video.hasClipRow).map(({ name, bytes }) => ({ name, bytes }));
  return { stills, videos, bytes: [...stills, ...videos].reduce((sum, object) => sum + object.bytes, 0) };
}

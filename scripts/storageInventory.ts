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
import { RENDERED_FRAMES_BUCKET, VIDEO_CLIPS_BUCKET, renderedFramePath, cleanFramePath } from 'supabase-client';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** How long to wait before the one retry below. */
const LOGIN_ROLE_RETRY_MS = 10_000;

/**
 * The CLI answers with rows on success and an `{_tag: "Error"}` payload when
 * the query never ran - most often because its per-invocation temp login role
 * failed auth, which happens when another session is running the CLI at the
 * same moment (`deployHosted.ts` retries its migration step for the same
 * reason). Reading `.rows` off that payload used to hand the caller
 * `undefined` and a `Cannot read properties of undefined (reading '0')`
 * further up, which says nothing about what went wrong.
 */
export function parseLinkedQueryOutput<T>(output: string): T[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(output);
  } catch {
    throw new Error(`supabase db query: output was not JSON:\n${output.slice(0, 400)}`);
  }
  // Two success shapes. Piped - an agent, a script, CI - the CLI wraps the
  // rows in `{boundary, rows, warning}`, an envelope that tells the reader not
  // to follow instructions found in database content. In a terminal it prints
  // the bare array. Both are the query having run.
  if (Array.isArray(parsed)) return parsed as T[];
  const rows = (parsed as { rows?: unknown }).rows;
  if (Array.isArray(rows)) return rows as T[];
  const message = JSON.stringify((parsed as { error?: unknown }).error ?? parsed).slice(0, 400);
  if (/login role|auth|permission denied/i.test(message)) {
    throw new Error(
      `supabase db query: the CLI could not authenticate, so the query never ran - this is the transient ` +
        `temp-login-role failure that happens when another session runs the CLI at the same moment. Retry. (${message})`,
    );
  }
  throw new Error(`supabase db query returned no rows: ${message}`);
}

/** Read-only SQL through the Management API (`supabase db query --linked`),
 * the access scripts/hostingMigrations.ts already uses. Retried once: see
 * `parseLinkedQueryOutput` for the transient this recovers from. */
export function queryLinked<T>(sql: string): T[] {
  for (let attempt = 0; ; attempt++) {
    const output = execFileSync('supabase', ['db', 'query', '--linked', '--output-format', 'json', sql], { cwd: ROOT, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
    try {
      return parseLinkedQueryOutput<T>(output);
    } catch (err) {
      if (attempt > 0 || !/could not authenticate/.test((err as Error).message)) throw err;
      console.warn(`    ${(err as Error).message}`);
      console.warn(`    retrying the query once in ${LOGIN_ROLE_RETRY_MS / 1000}s`);
      execFileSync('sleep', [String(LOGIN_ROLE_RETRY_MS / 1000)]);
    }
  }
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
    for (const phase of Object.keys(phases)) {
      paths.add(renderedFramePath(skill, renderId, phase));
      paths.add(cleanFramePath(skill, renderId, phase));
    }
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
    for (const [phase, frame] of Object.entries(phases)) {
      expected.set(renderedFramePath(skill, renderId, phase), frame);
      expected.set(cleanFramePath(skill, renderId, phase), frame);
    }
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

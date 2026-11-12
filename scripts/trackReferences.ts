import 'dotenv/config';
import { gzipSync } from 'node:zlib';
import { randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { analyzeReferenceClip, parseClipTracks, stillSeekMs, type LateralityConfig, type SkillDefinition } from 'pipeline';
import { loadSkill } from 'skill-registry';
import { SupabaseStore, TRACKS_BUCKET, VIDEO_CLIPS_BUCKET, referenceTracksPath, type SkillId } from 'supabase-client';
import { createTrackerClient, type TrackerClient } from '../api/src/trackerClient';
import { changedPhases } from './referenceDrift';

export const TRACKING_TIMEOUT_MS = 15 * 60 * 1000;
const POLL_INTERVAL_MS = 5000;
const VIDEO_URL_TTL_SECONDS = 3600;
type Store = Pick<SupabaseStore, 'getVideoClips' | 'getLatestPoseExtractionsForSkill' | 'createSignedUrl' | 'createSignedUploadUrl' | 'downloadTracks' | 'deleteObject' | 'uploadObject' | 'createPoseExtraction'>;
interface Dependencies {
  store: Store; tracker: TrackerClient; runId: string;
  now: () => number; sleep: (ms: number) => Promise<void>;
}
export interface ReferenceTrackingResult { clipId: string; label: string; phaseChanges?: string[]; error?: string }

async function waitForTracks(path: string, deps: Dependencies) {
  const deadline = deps.now() + TRACKING_TIMEOUT_MS;
  while (true) {
    try { return parseClipTracks(await deps.store.downloadTracks(path)); }
    catch (error) {
      // Only absence is a pending job. Permissions, transport and corrupt JSON
      // are real errors, not reasons to hide a failure for fifteen minutes.
      if (!(error instanceof Error) || !/object not found|not_found|404/i.test(error.message)) throw error;
      if (deps.now() >= deadline) throw new Error('tracking timed out after 15 minutes');
      await deps.sleep(Math.min(POLL_INTERVAL_MS, deadline - deps.now()));
    }
  }
}

async function trackOne(skill: SkillDefinition, clip: Awaited<ReturnType<Store['getVideoClips']>>[number], apply: boolean, deps: Dependencies) {
  const skillId = skill.id as SkillId;
  const scratch = referenceTracksPath(skillId, clip.id, deps.runId, true);
  const permanent = referenceTracksPath(skillId, clip.id, deps.runId);
  let permanentUploaded = false;
  let persisted = false;
  let originalError: unknown;
  try {
    const videoUrl = await deps.store.createSignedUrl(VIDEO_CLIPS_BUCKET, clip.storage_path, VIDEO_URL_TTL_SECONDS);
    const tracksUploadUrl = await deps.store.createSignedUploadUrl(TRACKS_BUCKET, scratch);
    await deps.tracker.submit({ clipId: clip.id, videoUrl, tracksUploadUrl, objects: skill.tracking?.objects ?? [], callbackUrl: null });
    const tracks = await waitForTracks(scratch, deps);
    const analysis = analyzeReferenceClip(tracks.body, skill.laterality as LateralityConfig, skill, { objects: tracks.objects });
    if (apply) {
      // Versioned output becomes durable only after validation and analysis.
      await deps.store.uploadObject(TRACKS_BUCKET, permanent, gzipSync(JSON.stringify(tracks)), 'application/gzip');
      permanentUploaded = true;
      await deps.store.createPoseExtraction({ clipId: clip.id, fps: analysis.fps, canonicalYawDegrees: analysis.canonicalYawDegrees,
        shootingSide: analysis.side, keyFrames: analysis.phases, features: analysis.metrics, landmarks: tracks.body,
        extractionSource: 'gpu_server', tracksPath: permanent, trackerVersion: tracks.trackerVersion,
        phaseSeekMs: Object.fromEntries(Object.entries(analysis.phases).map(([phase, frame]) => [phase, stillSeekMs(tracks.body, frame)])) });
      persisted = true;
    }
    return analysis;
  } catch (error) {
    originalError = error;
    throw error;
  } finally {
    const cleanupErrors: string[] = [];
    const paths = permanentUploaded && !persisted ? [permanent, scratch] : [scratch];
    for (const path of paths) {
      try { await deps.store.deleteObject(TRACKS_BUCKET, path); }
      catch (error) { cleanupErrors.push(`${path}: ${error instanceof Error ? error.message : String(error)}`); }
    }
    if (cleanupErrors.length) throw new Error([
      originalError ? String(originalError) : persisted ? 'Row persisted successfully' : 'Tracking succeeded',
      `cleanup failed: ${cleanupErrors.join('; ')}`,
    ].join('; '));
  }
}

/** Dry run performs paid tracking and transient Storage writes, but never
 * changes database rows or existing tracks. Each invocation needs a fresh runId. */
export async function trackReferences(skill: SkillDefinition, apply: boolean, deps: Dependencies): Promise<ReferenceTrackingResult[]> {
  const clips = await deps.store.getVideoClips(skill.id as SkillId, 'reference');
  const current = await deps.store.getLatestPoseExtractionsForSkill(skill.id as SkillId, 'reference');
  const results: ReferenceTrackingResult[] = [];
  for (const clip of clips) {
    const result: ReferenceTrackingResult = { clipId: clip.id, label: clip.label ?? clip.id };
    try {
      const analysis = await trackOne(skill, clip, apply, deps);
      result.phaseChanges = changedPhases(analysis.phases, current.find((row) => row.clip_id === clip.id)?.key_frames ?? null);
    } catch (error) { result.error = error instanceof Error ? error.message : String(error); }
    results.push(result);
  }
  return results;
}

export async function main(args = process.argv.slice(2), env = process.env) {
  const skillId = args.find((arg) => !arg.startsWith('--'));
  if (!skillId || args.some((arg) => arg.startsWith('--') && arg !== '--apply')) throw new Error('Usage: track-references <skill> [--apply]');
  const missing = ['TRACKER_SUBMIT_URL', 'TRACKER_SUBMIT_TOKEN', 'SUPABASE_URL', 'SUPABASE_SECRET_KEY'].filter((key) => !env[key]);
  if (missing.length) throw new Error(`Missing configuration: ${missing.join(', ')}`);
  console.log('This run spends GPU budget and writes temporary Storage objects, including in dry run. Obey docs/DEPLOYMENT.md Modal budget policy.');
  const results = await trackReferences(loadSkill(skillId), args.includes('--apply'), {
    store: new SupabaseStore('service', { url: env.SUPABASE_URL, serviceKey: env.SUPABASE_SECRET_KEY }), tracker: createTrackerClient({ submitUrl: env.TRACKER_SUBMIT_URL!, submitToken: env.TRACKER_SUBMIT_TOKEN! }),
    runId: randomUUID(), now: Date.now, sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  });
  for (const result of results) console.log(`${result.label}: ${result.error ? `FAILED: ${result.error}` : result.phaseChanges?.join(', ') || 'unchanged phases'}`);
  if (results.some((result) => result.error)) process.exitCode = 1;
  console.log(args.includes('--apply') ? 'Review results, then rebuild bands and verify reference stills/phases.' : 'DRY RUN: no database rows or permanent tracks written. Human review of every phase move is required before --apply.');
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main().catch((error) => { console.error(error); process.exitCode = 1; });

// Shared rendering step used by both reference-clip caching
// (renderExtractionStills.ts) and live attempt processing
// (analyzeAttempt.ts): for each of a clip's four key-frame phases, draw the
// skeleton overlay (+ an optional flaw-callout circle) onto the source
// video's own frame at that timestamp, and upload it to `rendered-frames`.
//
// Two-pass rendering per docs/PIPELINE.md §11: the base skeleton overlay
// needs nothing but pose extraction, but a flaw callout needs a
// priority-joint pick, which only exists after coaching feedback runs. A
// reference clip never gets one (`priorityJointFor` omitted - it's the gold
// standard, nothing to flag); an attempt does, once `coach`'s output is in
// hand.
import fs from 'node:fs';
import path from 'node:path';
import type { FrameLandmarks, Phase, Phases, Side } from 'pipeline';
import type { Joint } from 'coach';
import { SupabaseStore, RENDERED_FRAMES_BUCKET, renderedFramePath, type SkillId } from 'supabase-client';
import { renderAnnotatedFrame } from './renderAnnotatedFrame';

const PHASES: Phase[] = ['setup', 'dip', 'release', 'followThrough'];

export interface RenderKeyFrameStillsInput {
  store: SupabaseStore;
  skill: SkillId;
  /** Keys the uploaded paths (`<skill>/<extractionId>/<phase>.png`) - the
   * `pose_extractions.id` this landmark data belongs to. */
  extractionId: string;
  videoPath: string;
  fps: number;
  landmarks: FrameLandmarks[];
  phases: Phases;
  side: Side;
  /** Returns the joint to circle for a phase, or null for no callout.
   * Omit entirely for a reference clip - there is no flaw to flag. */
  priorityJointFor?: (phase: Phase) => Joint | null;
  /** Local scratch directory for the intermediate PNG before upload -
   * caller owns cleanup of this directory, matching every other script's
   * `output/` convention. */
  workDir: string;
}

/** Renders and uploads all four key-frame stills for one extraction.
 * Skips (and warns on) any phase whose frame has no detected image
 * landmarks, rather than failing the whole clip over one bad frame. */
export async function renderKeyFrameStills({
  store,
  skill,
  extractionId,
  videoPath,
  fps,
  landmarks,
  phases,
  side,
  priorityJointFor,
  workDir,
}: RenderKeyFrameStillsInput): Promise<void> {
  await store.ensureBucket(RENDERED_FRAMES_BUCKET);
  fs.mkdirSync(workDir, { recursive: true });

  for (const phase of PHASES) {
    const frameIdx = phases[phase];
    const fl = landmarks[frameIdx];
    if (!fl?.detected || !fl.image) {
      console.warn(`  ${phase}: frame ${frameIdx} not detected, skipping still`);
      continue;
    }
    const stillLocal = path.join(workDir, `${extractionId}_${phase}.png`);
    await renderAnnotatedFrame({
      videoPath,
      timestampSeconds: frameIdx / fps,
      imageLandmarks: fl.image,
      side,
      priorityJoint: priorityJointFor?.(phase) ?? null,
      outPath: stillLocal,
    });
    const remotePath = renderedFramePath(skill, extractionId, phase);
    await store.uploadObject(RENDERED_FRAMES_BUCKET, remotePath, fs.readFileSync(stillLocal), 'image/png');
    console.log(`  uploaded ${remotePath}`);
  }
}

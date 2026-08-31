// Shared rendering step used by reference-clip caching
// (renderExtractionStills.ts), live attempt processing (mocapWorker.ts,
// coachWorker.ts), and the deprecated Python dev-loop (analyzeAttempt.ts):
// for each key-frame phase the extraction resolved, draw the skeleton overlay (+
// an optional flaw-callout circle) onto the phase's raw frame, and upload it
// to `rendered-frames`. The raw frame itself comes from either a full video
// (ffmpeg-grabbed, `source.kind === 'fromVideo'`) or an already-extracted
// still (`source.kind === 'preExtracted'` - ADR 0015's on-device attempt
// path, where the app grabbed the exact frame itself and only ~4 small
// JPEGs, never the video, reached the server) - see StillSource in
// renderAnnotatedFrame.ts.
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
import { renderAnnotatedFrame, type StillSource } from './renderAnnotatedFrame';

export interface RenderKeyFrameStillsInput {
  store: SupabaseStore;
  skill: SkillId;
  /** Keys the uploaded paths (`<skill>/<extractionId>/<phase>.png`) - the
   * `pose_extractions.id` this landmark data belongs to. */
  extractionId: string;
  /** Where each phase's raw frame comes from - one video for every phase
   * (`fromVideo`), or one already-extracted still per phase
   * (`perPhase`, keyed the same as `phases`/`landmarks`). */
  source:
    | { kind: 'fromVideo'; videoPath: string; fps: number }
    | { kind: 'perPhase'; stillPaths: Partial<Record<Phase, string>> };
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

/** Renders and uploads one key-frame still per phase the extraction
 * resolved, all phases concurrently - each is a fully independent (ffmpeg frame
 * grab, canvas draw, storage upload) chain: different source timestamp,
 * different local output file, different remote path, nothing shared but
 * the read-only input video.
 *
 * `allSettled`, not `all`: this function never throws over a single phase
 * failing, on purpose, the same tolerance the "not detected" skip below
 * already has - a bad frame (or a transient ffmpeg hiccup) shouldn't fail
 * an otherwise-good attempt over one missing still. This is also a
 * correctness requirement, not just a nicety, now that the phases run
 * concurrently: with `Promise.all`, one phase throwing rejects immediately
 * WITHOUT waiting for the other in-flight chains to finish, and the
 * caller's own `finally` (which deletes the shared source video) can then
 * run while those other phases are still mid-render - a real, reproduced
 * intermittent ENOENT this fixes at the root, not just the symptom
 * (renderAnnotatedFrame.ts's random temp filename is the OTHER half of
 * that fix - collision-proof either way, but this stops failures from
 * racing at all). */
function sourceFor(source: RenderKeyFrameStillsInput['source'], phase: Phase, frameIdx: number): StillSource | null {
  if (source.kind === 'fromVideo') {
    return { kind: 'fromVideo', videoPath: source.videoPath, timestampSeconds: frameIdx / source.fps };
  }
  const stillPath = source.stillPaths[phase];
  return stillPath ? { kind: 'preExtracted', stillPath } : null;
}

export async function renderKeyFrameStills({
  store,
  skill,
  extractionId,
  source,
  landmarks,
  phases,
  side,
  priorityJointFor,
  workDir,
}: RenderKeyFrameStillsInput): Promise<void> {
  // The set detection actually RESOLVED - deliberately not the skill's
  // declared phaseOrder: a phase the skill declares but detection failed to
  // resolve has no frame to render and must not have a still requested for
  // it. Bound to one local because the failure report below indexes back
  // into the array this loop maps over; the two must be the same list for
  // that pairing to name the right phase.
  const phaseNames = Object.keys(phases);
  if (phaseNames.length === 0) {
    throw new Error(
      `renderKeyFrameStills: extraction ${extractionId} (skill ${skill}) resolved no phases - nothing to render`,
    );
  }

  await store.ensureBucket(RENDERED_FRAMES_BUCKET);
  fs.mkdirSync(workDir, { recursive: true });

  const results = await Promise.allSettled(
    phaseNames.map(async (phase) => {
      const frameIdx = phases[phase];
      const fl = landmarks[frameIdx];
      if (!fl?.detected || !fl.image) {
        console.warn(`  ${phase}: frame ${frameIdx} not detected, skipping still`);
        return;
      }
      const stillSource = sourceFor(source, phase, frameIdx);
      if (!stillSource) {
        console.warn(`  ${phase}: no pre-extracted still available, skipping`);
        return;
      }
      const stillLocal = path.join(workDir, `${extractionId}_${phase}.png`);
      await renderAnnotatedFrame({
        source: stillSource,
        imageLandmarks: fl.image,
        side,
        priorityJoint: priorityJointFor?.(phase) ?? null,
        outPath: stillLocal,
      });
      const remotePath = renderedFramePath(skill, extractionId, phase);
      await store.uploadObject(RENDERED_FRAMES_BUCKET, remotePath, fs.readFileSync(stillLocal), 'image/png');
      console.log(`  uploaded ${remotePath}`);
    }),
  );

  results.forEach((result, i) => {
    if (result.status === 'rejected') {
      console.warn(`  ${phaseNames[i]}: still render failed, skipping - ${result.reason}`);
    }
  });
}

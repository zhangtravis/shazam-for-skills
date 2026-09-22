// Shared rendering step used by reference-clip caching
// (renderExtractionStills.ts) and the deprecated Python dev-loop
// (analyzeAttempt.ts): for each key-frame phase the extraction resolved,
// draw the skeleton overlay (+ an optional flaw-callout circle) onto the
// phase's raw frame, and upload it to `rendered-frames`. The raw frame
// itself is always ffmpeg-grabbed from a full video (`source.kind ===
// 'fromVideo'`) - as of issue #44 attempts are rendered on-device instead,
// so the other source this function once supported (an already-extracted
// still the workers downloaded) is gone. See StillSource in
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
import { SupabaseStore, RENDERED_FRAMES_BUCKET, renderedFramePath, cleanFramePath, type SkillId } from 'supabase-client';
import { renderAnnotatedFrame, type StillSource } from './renderAnnotatedFrame';

export interface RenderKeyFrameStillsInput {
  store: SupabaseStore;
  skill: SkillId;
  /** Keys the uploaded paths (`<skill>/<extractionId>/<phase>.jpg`) - the
   * `pose_extractions.id` this landmark data belongs to. */
  extractionId: string;
  /** Where each phase's raw frame comes from - one video, shared across
   * every phase. */
  source: { kind: 'fromVideo'; videoPath: string };
  landmarks: FrameLandmarks[];
  phases: Phases;
  side: Side;
  /** Returns the joint to circle for a phase, or null for no callout.
   * Omit entirely for a reference clip - there is no flaw to flag. */
  priorityJointFor?: (phase: Phase) => string | null;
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
function sourceFor(source: RenderKeyFrameStillsInput['source'], frameIdx: number): StillSource {
  // By frame index, not by `frameIdx / fps`: the landmark series counts
  // frames from one sequential decode, and so does `select=eq(n,N)`, so the
  // still is the frame the skeleton was measured on by construction - no fps,
  // no timestamp rounding, nothing that drifts with the frame index (a real
  // attempt's stills sat two frames ahead of their skeletons that way,
  // 2026-09-15).
  return { kind: 'fromVideo', videoPath: source.videoPath, frameIndex: frameIdx };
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
      const stillSource = sourceFor(source, frameIdx);
      const stillLocal = path.join(workDir, `${extractionId}_${phase}.jpg`);
      const cleanLocal = path.join(workDir, `${extractionId}_${phase}.clean.jpg`);
      await renderAnnotatedFrame({
        source: stillSource,
        imageLandmarks: fl.image,
        side,
        priorityJoint: priorityJointFor?.(phase) ?? null,
        outPath: stillLocal,
        cleanOutPath: cleanLocal,
      });
      const remotePath = renderedFramePath(skill, extractionId, phase);
      await store.uploadObject(RENDERED_FRAMES_BUCKET, remotePath, fs.readFileSync(stillLocal), 'image/jpeg', { frame: String(frameIdx) });
      await store.uploadObject(RENDERED_FRAMES_BUCKET, cleanFramePath(skill, extractionId, phase), fs.readFileSync(cleanLocal), 'image/jpeg', { frame: String(frameIdx) });
      console.log(`  uploaded ${remotePath} and clean companion`);
    }),
  );

  results.forEach((result, i) => {
    if (result.status === 'rejected') {
      console.warn(`  ${phaseNames[i]}: still render failed, skipping - ${result.reason}`);
    }
  });
}

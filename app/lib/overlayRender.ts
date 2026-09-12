// The app's one path from landmarks to a drawn image. Both passes go through
// it: the base skeleton right after on-device analysis, and the same
// skeleton plus a flaw-callout circle once coaching lands (issue #44,
// docs/PIPELINE.md §11).
//
// It builds the plan with `pipeline`'s buildOverlayPlan - the SAME function
// scripts/renderAnnotatedFrame.ts uses for the reference stills these sit
// beside on screen - and hands it to the native rasterizer as JSON. Nothing
// about what a skeleton looks like is decided here.
import { Directory, File, Paths } from 'expo-file-system';
import { buildOverlayPlan, type Landmark, type Phase, type Side } from 'pipeline';
import PoseExtractor from '../modules/pose-extractor/src/PoseExtractorModule';

export interface PhaseOverlayInput {
  /** Local `file://` path of the raw, un-annotated JPEG for this phase. */
  stillPath: string;
  /** Image-space landmarks of that phase's key frame - `FrameLandmarks.image`. */
  landmarks: Landmark[];
}

/** Rendered JPEGs are upload scratch: once they are in `rendered-frames` the
 * app reads them back through a signed URL like any other client. `cache`,
 * not `document`, so the OS may reclaim them - unlike pendingStills.ts's
 * INPUTS, which must survive a restart. */
const RENDER_DIR = 'overlay-renders';

/**
 * One JPEG per phase, drawn locally, returned as `file://` paths.
 *
 * `allSettled`, not `all`: a single bad phase must not cost the others.
 * That matches renderKeyFrameStills' own tolerance and the app's existing
 * "Not detected" fallback in AttemptComparisonCard - a missing still is a
 * visible, recoverable gap, never a failed attempt.
 */
export async function renderPhaseOverlays(
  attemptId: string,
  phases: Record<Phase, PhaseOverlayInput>,
  side: Side,
  priorityJointFor: (phase: Phase) => string | null,
  calloutColorFor: (phase: Phase) => string | undefined = () => undefined,
): Promise<Partial<Record<Phase, string>>> {
  const dir = new Directory(Paths.cache, RENDER_DIR);
  if (!dir.exists) dir.create({ intermediates: true });

  const phaseNames = Object.keys(phases);
  const results = await Promise.allSettled(
    phaseNames.map(async (phase) => {
      const { stillPath, landmarks } = phases[phase];
      const plan = buildOverlayPlan(landmarks, side, priorityJointFor(phase), calloutColorFor(phase));
      const out = new File(dir, `${attemptId}_${phase}.jpg`);
      return PoseExtractor.renderOverlay(stillPath, JSON.stringify(plan), out.uri);
    }),
  );

  const rendered: Partial<Record<Phase, string>> = {};
  results.forEach((result, i) => {
    if (result.status === 'fulfilled') {
      rendered[phaseNames[i]] = result.value;
    } else {
      console.warn(`[overlayRender] ${phaseNames[i]}: render failed, skipping that phase:`, result.reason);
    }
  });
  return rendered;
}

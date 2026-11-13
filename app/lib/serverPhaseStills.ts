import type { Phase, Side } from 'pipeline';
import PoseExtractor from '../modules/pose-extractor/src/PoseExtractorModule';
import type { PhaseFrames } from './api';
import type { PendingPhase } from './pendingStills';

export async function grabPhaseStills(videoUri: string, frames: PhaseFrames) {
  if (frames.side !== 'left' && frames.side !== 'right') throw new Error(`Unknown phase-frame side: ${frames.side}`);
  const phaseSeekMs: Record<string, number> = {};
  const skipped: string[] = [];
  const detected = Object.entries(frames.phases).filter(([phase, frame]) => {
    if (!Number.isFinite(frame.seekMs) || frame.seekMs < 0) throw new Error(`Invalid seek time for ${phase}`);
    phaseSeekMs[phase] = frame.seekMs;
    if (frame.image?.length) return true;
    skipped.push(phase);
    console.warn(`[phaseStills] ${phase}: no detected body, skipping still`);
    return false;
  });
  const paths = detected.length ? await PoseExtractor.extractStills(videoUri, detected.map(([, frame]) => frame.seekMs)) : [];
  if (paths.length !== detected.length) throw new Error('The frame grabber returned an incomplete set of stills.');
  const inputs: Record<Phase, PendingPhase> = Object.fromEntries(detected.map(([phase, frame], index) => [phase, { stillPath: paths[index], landmarks: frame.image! }]));
  return { side: frames.side as Side, inputs, phaseSeekMs, skipped };
}

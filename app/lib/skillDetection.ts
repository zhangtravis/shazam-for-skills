// Which skill a just-recorded clip should be analysed as, when the athlete
// has not chosen one.
//
// The capture screen used to open on a fixed default (basketball) and keep
// it until someone noticed the picker, so a golf swing was analysed as a
// free throw and there was no way back from the results screen (2026-09-15).
// Nothing here ever guesses on a failure: every path that cannot decide
// returns the skills to ASK about, which costs one tap and cannot be wrong.
import { File } from 'expo-file-system';
import PoseExtractor from '../modules/pose-extractor/src/PoseExtractorModule';
import { classifyClip, listSkills } from './api';

/** The record screen's "let the app work it out" option - not a skill id, and
 * never sent to the server as one. */
export const AUTO_SKILL = 'auto';

export type SkillDecision = { skill: string } | { choices: string[] };

/**
 * `chosen` is whatever the picker is set to. Anything other than
 * `AUTO_SKILL` is the athlete's own decision and is returned untouched -
 * detection never overrides a person who has said what they are practising.
 */
export async function decideSkill(videoUri: string, durationMs: number, chosen: string): Promise<SkillDecision> {
  if (chosen !== AUTO_SKILL) return { skill: chosen };
  try {
    const times = classificationSeekMs(durationMs);
    if (times.length === 0) {
      console.warn('[skillDetection] no usable clip duration; asking instead');
      return { choices: await askableSkills() };
    }
    const stillPaths = await PoseExtractor.extractStills(videoUri, times);
    const images = stillPaths.map((path) => new File(path).base64Sync());
    const result = await classifyClip(images);
    if (result.skill) return { skill: result.skill };
    return { choices: result.choices.length > 0 ? result.choices : await askableSkills() };
  } catch (err) {
    // Offline, a model timeout, a clip it cannot read: ask.
    console.warn('[skillDetection] could not detect the skill; asking instead:', err);
    return { choices: await askableSkills() };
  }
}

async function askableSkills(): Promise<string[]> {
  try {
    return await listSkills();
  } catch (err) {
    console.warn('[skillDetection] could not list skills to ask about:', err);
    return [];
  }
}

export function classificationSeekMs(durationMs: number): number[] {
  if (!Number.isFinite(durationMs) || durationMs <= 0) return [];
  return [0.2, 0.4, 0.6, 0.8].map((fraction) => Math.round(durationMs * fraction));
}

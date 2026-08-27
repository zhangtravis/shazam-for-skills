import type { DiffResult } from 'pipeline';
import type { CoachClient, CoachClientResponse, SkillConfig } from '../src/types';

/** Realistic diff shape. Note followThroughHold has a zero-width band
 * (single-clip reference group). */
export function makeDiff(): DiffResult {
  return {
    elbowAngle: { phase: 'setup', userValue: 74.4, referenceMean: 85, referenceRange: [80, 90], deltaFromMean: -10.6, inBand: false },
    stanceWidthRatio: { phase: 'setup', userValue: 1.4, referenceMean: 1.1, referenceRange: [1.0, 1.2], deltaFromMean: 0.3, inBand: false },
    kneeBend: { phase: 'dip', userValue: 120, referenceMean: 118, referenceRange: [112, 124], deltaFromMean: 2, inBand: true },
    elbowFlare: { phase: 'release', userValue: 12, referenceMean: 2, referenceRange: [0, 4], deltaFromMean: 10, inBand: false },
    releaseElbowExtension: { phase: 'release', userValue: 158, referenceMean: 171, referenceRange: [167, 175], deltaFromMean: -13, inBand: false },
    followThroughHold: { phase: 'followThrough', userValue: 0.1, referenceMean: 0.4, referenceRange: [0.4, 0.4], deltaFromMean: -0.3, inBand: false },
  };
}

export function makeSkill(): SkillConfig {
  return {
    id: 'basketball-free-throw',
    name: 'Basketball Free Throw',
    instructions: ['Feet shoulder-width', 'Elbow under the ball'],
    drills: [
      { name: 'Wall form shooting', why: 'catalog why 1', how: 'catalog how 1', fixes: ['elbowFlare', 'elbowAngle'] },
      { name: 'One-hand form shots', why: 'catalog why 2', how: 'catalog how 2', fixes: ['releaseElbowExtension', 'followThroughHold'] },
      { name: 'Chair shooting', why: 'catalog why 3', how: 'catalog how 3', fixes: ['kneeBend', 'stanceWidthRatio'] },
    ],
    phaseOrder: ['setup', 'dip', 'release', 'followThrough'],
    metrics: [
      { name: 'elbowAngle', label: 'Elbow angle', unit: 'deg' },
      { name: 'stanceWidthRatio', label: 'Stance width vs shoulders', unit: 'ratio' },
      { name: 'kneeBend', label: 'Knee bend', unit: 'deg' },
      { name: 'elbowFlare', label: 'Elbow flare from vertical', unit: 'deg' },
      { name: 'releaseElbowExtension', label: 'Elbow extension', unit: 'deg' },
      { name: 'followThroughHold', label: 'Follow-through hold', unit: 's' },
    ],
  };
}

export function makeToolInput(): Record<string, unknown> {
  return {
    phases: [
      { phase: 'setup', feedback: 'Setup: elbow at 74° vs 85°.', priorityJoint: 'elbow' },
      { phase: 'dip', feedback: 'Dip looks solid.', priorityJoint: null },
      { phase: 'release', feedback: 'Elbow flares 12° vs 2°.', priorityJoint: 'elbow' },
      { phase: 'followThrough', feedback: 'Hold it longer.', priorityJoint: 'wrist' },
    ],
    overallFeedback: 'Biggest fix: elbow flare at release.',
    drillNames: ['Wall form shooting', 'One-hand form shots'],
    progressNote: 'model wrote this unprompted',
  };
}

export function fakeClient(response: CoachClientResponse): CoachClient {
  return { messages: { create: async () => response } };
}

export function throwingClient(message = 'simulated API outage'): CoachClient {
  return {
    messages: {
      create: async () => {
        throw new Error(message);
      },
    },
  };
}

export function toolUseResponse(input: Record<string, unknown>): CoachClientResponse {
  return {
    stop_reason: 'tool_use',
    content: [{ type: 'tool_use', name: 'submit_coaching', input }],
  };
}

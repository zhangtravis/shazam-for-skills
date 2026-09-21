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
    // whyItMatters strings are the authored basketball copy from
    // content/skills/basketball-free-throw.json, verbatim - so a fixture
    // assertion and a real attempt read the same words.
    metrics: [
      { name: 'elbowAngle', label: 'Elbow angle', unit: 'deg', whyItMatters: "The shooting elbow's angle at setup sets where the ball starts its path. Too open and the shot becomes a push from the chest; too closed and there is no room left to extend through the ball." },
      { name: 'stanceWidthRatio', label: 'Stance width vs shoulders', unit: 'ratio', whyItMatters: 'Stance width is what the whole shot balances on. Too narrow and the body sways to find stability mid-shot; too wide and the legs cannot drive straight up, so power comes from the arms instead.' },
      { name: 'kneeBend', label: 'Knee bend', unit: 'deg', whyItMatters: "The dip is where a free throw's power comes from. Too shallow and the arms have to supply the distance, which is what makes a shot flat and short; too deep and the rhythm lengthens and timing drifts between attempts." },
      { name: 'elbowFlare', label: 'Elbow flare from vertical', unit: 'deg', whyItMatters: 'An elbow that drifts away from the body at release sends the ball across the target line rather than along it. That turns a miss into a left or right miss, which is far harder to correct by feel than a short one.' },
      { name: 'releaseElbowExtension', label: 'Elbow extension', unit: 'deg', whyItMatters: "Full extension at release is what puts the last of the arm's speed into the ball and lets the wrist finish the same way each time. Stopping short leaves the shot's distance to be made up by the shoulder, which varies attempt to attempt." },
      { name: 'followThroughHold', label: 'Follow-through hold', unit: 's', whyItMatters: 'Holding the follow-through is not decoration; it is the evidence that nothing pulled away early. A hand that drops immediately usually means the release was being steered rather than let go.' },
    ],
  };
}

/** Every field here is deliberately within its FIELD_BUDGETS cap and free of
 * digits - what a compliant model call returns, post-redesign. Tests that
 * need an over-budget or numeric value to exercise the enforcement path
 * build their own phase object (see generateFeedback.test.ts's `phase()`
 * helper) rather than mutating this one, so this fixture can be asserted on
 * by exact equality without every caller needing to know it now goes through
 * `applyFieldBudget` first. */
export function makeToolInput(): Record<string, unknown> {
  return {
    phases: [
      { phase: 'setup', headline: 'Elbow starts too closed', observation: 'Elbow angle is tighter than the reference at setup.',
        whyItMatters: 'There is no room left to extend through the ball.', correction: 'Let the elbow open under the ball.', priorityJoint: 'elbow', cue: 'Let the elbow open under the ball' },
      { phase: 'dip', headline: 'Consistent here', observation: 'Knee bend landed inside the reference range.',
        whyItMatters: null, correction: null, priorityJoint: null, cue: null },
      { phase: 'release', headline: 'Elbow flares at release', observation: 'Elbow flare is wider than the reference at release.',
        whyItMatters: 'The ball leaves across the target line rather than along it.', correction: 'Finish with the forearm stacked over the elbow.', priorityJoint: 'elbow', cue: 'Finish with the forearm stacked over the elbow' },
      { phase: 'followThrough', headline: 'Hand drops early', observation: 'Follow-through hold is shorter than the reference.',
        whyItMatters: 'A hand that drops early usually means the release was steered.', correction: 'Hold the finish until the ball lands.', priorityJoint: 'wrist', cue: 'Hold the finish until the ball lands' },
    ],
    overallFeedback: 'Biggest fix: elbow flare at release.',
    drillNames: ['Wall form shooting', 'One-hand form shots'],
    drillRationale: 'Wall form shooting locks the elbow path before the finish.',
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

import { MEASUREMENTS, STRATEGIES, type SkillDefinition } from 'pipeline';

function skillLabel(skill: SkillDefinition): string {
  return `skill "${skill.id}" (content/skills/${skill.id}.json)`;
}

/**
 * The boundary that replaces compile-time exhaustiveness now that a skill's
 * metrics/phases are data rather than a hardcoded TS module (#11). Every
 * failure below names the skill (via its id, which is also its filename)
 * and the offending field, so a bad edit fails loudly at load time instead
 * of producing a silently wrong number three pipeline stages downstream.
 *
 * Exported separately from `loadSkill` (rather than folded in privately) so
 * a caller can validate a skill object it constructed in memory - see
 * test/load.test.ts's last two cases, which spread a loaded skill and
 * override `metrics` to exercise a single rule without writing a bad file
 * to disk.
 */
export function validateSkill(skill: SkillDefinition): SkillDefinition {
  const label = skillLabel(skill);
  const declaredPhases = new Set(skill.phases.map((p) => p.name));
  const declaredSignals = new Set(skill.frameSignals.map((s) => s.name));

  for (const signal of skill.frameSignals) {
    if (!(signal.fn in MEASUREMENTS)) {
      throw new Error(
        `${label}: frameSignal "${signal.name}" fn "${signal.fn}" is not a known measurement ` +
          `(pipeline/src/measurements.ts). Available: ${Object.keys(MEASUREMENTS).join(', ')}`,
      );
    }
  }

  for (const phase of skill.phases) {
    if (!(phase.strategy in STRATEGIES)) {
      throw new Error(
        `${label}: phase "${phase.name}" strategy "${phase.strategy}" is not a known strategy ` +
          `(pipeline/src/strategies.ts). Available: ${Object.keys(STRATEGIES).join(', ')}`,
      );
    }
  }

  // phaseOrder is a second, independent phase vocabulary from `phases[]` -
  // `phases[]` is RESOLUTION order (a later phase may reference an earlier
  // one), `phaseOrder` is DISPLAY order for coach/app rendering. Nothing
  // required them to name the same set until this check: coach's
  // groupDiffByPhase and app's own copy (app/lib/metricInfo.ts) both throw
  // at runtime, deep in a render or a Claude call, on a metric.phase that
  // phaseOrder doesn't cover - see docs/decisions/0016-skill-registry-
  // verdict.md item 5. Catch both directions here instead, at load time,
  // same reasoning as every other check in this function.
  const declaredPhaseOrder = new Set(skill.phaseOrder);
  for (const phase of skill.phaseOrder) {
    if (!declaredPhases.has(phase)) {
      throw new Error(
        `${label}: phaseOrder names "${phase}", which is not a declared phases[].name ` +
          `(declared phases: ${[...declaredPhases].join(', ') || '(none)'})`,
      );
    }
  }

  for (const metric of skill.metrics) {
    if (typeof metric.whyItMatters !== 'string' || metric.whyItMatters.trim() === '') {
      throw new Error(
        `${label}: metric "${metric.name}" does not declare whyItMatters - every metric must ` +
          `carry the plain-English mechanism the coach grounds its explanation in. See ` +
          `docs/superpowers/specs/2026-09-10-per-phase-coaching-design.md § 3.`,
      );
    }
    if (metric.directions !== undefined) {
      // Both sides or neither: the coach and the metric row pick the side the
      // athlete is on, and half a declaration would silently leave one side
      // on the two-sided copy while the other reads as authored.
      for (const side of ['above', 'below'] as const) {
        const direction = metric.directions[side];
        if (!direction || typeof direction.label !== 'string' || direction.label.trim() === '') {
          throw new Error(`${label}: metric "${metric.name}" directions.${side}.label is missing - declare both sides or neither`);
        }
        if (direction.whyItMatters !== undefined && (typeof direction.whyItMatters !== 'string' || direction.whyItMatters.trim() === '')) {
          throw new Error(`${label}: metric "${metric.name}" directions.${side}.whyItMatters is empty - omit it to fall back to whyItMatters`);
        }
      }
    }
    if (!declaredPhases.has(metric.phase)) {
      throw new Error(
        `${label}: metric "${metric.name}" phase "${metric.phase}" is not declared ` +
          `(declared phases: ${[...declaredPhases].join(', ') || '(none)'})`,
      );
    }
    if (!declaredPhaseOrder.has(metric.phase)) {
      throw new Error(
        `${label}: metric "${metric.name}" phase "${metric.phase}" is not in the skill's ` +
          `phaseOrder [${skill.phaseOrder.join(', ')}] - coach/app group a diff by phaseOrder and ` +
          `throw on a metric they can't place, so this metric would crash a real attempt instead ` +
          `of failing at load time.`,
      );
    }
    if (!declaredSignals.has(metric.signal)) {
      throw new Error(
        `${label}: metric "${metric.name}" signal "${metric.signal}" is not declared ` +
          `(declared frame signals: ${[...declaredSignals].join(', ') || '(none)'})`,
      );
    }
    // MetricDecl.visibility's own doc comment (pipeline/src/skill.ts) says it
    // "must match a FrameSignalDecl.name" - enforce that, same as `signal`.
    if (metric.visibility !== undefined && !declaredSignals.has(metric.visibility)) {
      throw new Error(
        `${label}: metric "${metric.name}" visibility "${metric.visibility}" is not declared ` +
          `(declared frame signals: ${[...declaredSignals].join(', ') || '(none)'})`,
      );
    }
    // A baselinePhase metric (computePhaseMetrics's two-phase-difference
    // branch, pipeline/src/metrics.ts) reads both phase frames directly and
    // NEVER calls bestVisibleFrameNear - so `visibility` on such a metric is
    // not merely unused, it is a false claim that occlusion-aware frame
    // selection is happening. Rejected outright rather than silently
    // ignored: a silently-accepted decorative field is exactly what let
    // three inert `visibility` declarations sit undetected in
    // golf-iron-swing.json's first authored version, and it would let a
    // future author's typo'd signal name pass validation while implying
    // behaviour that categorically does not run. See task-9-report.md's fix
    // round 1.
    if (metric.baselinePhase !== undefined && metric.visibility !== undefined) {
      throw new Error(
        `${label}: metric "${metric.name}" declares both baselinePhase "${metric.baselinePhase}" and ` +
          `visibility "${metric.visibility}" - computePhaseMetrics (pipeline/src/metrics.ts) never calls ` +
          `bestVisibleFrameNear for a baselinePhase metric, so visibility here is not unused, it is a false ` +
          `claim of occlusion-aware frame selection. Remove "visibility" from this metric.`,
      );
    }
    // sampleRadiusSeconds only changes the single-frame read (metrics.ts
    // `medianAround`). On a hold ("s") or a baselinePhase difference it would
    // be another decorative field, for the same reason as visibility above.
    if (metric.sampleRadiusSeconds !== undefined) {
      if (metric.unit === 's' || metric.baselinePhase !== undefined) {
        throw new Error(
          `${label}: metric "${metric.name}" declares sampleRadiusSeconds, which only applies to a single-frame ` +
            `reading - not to a hold (unit "s") or a baselinePhase difference. Remove it.`,
        );
      }
      if (!(metric.sampleRadiusSeconds > 0)) {
        throw new Error(`${label}: metric "${metric.name}" sampleRadiusSeconds must be a positive number of seconds, got ${metric.sampleRadiusSeconds}`);
      }
    }
    // Carried from Task 5's review: computePhaseMetrics (pipeline/src/metrics.ts)
    // reads visibility with a non-null assertion for every metric that is
    // neither unit "s" nor a baselinePhase difference - an invariant nothing
    // enforced until now. Made explicit here rather than left as a runtime
    // crash three stages downstream. A baselinePhase metric is EXEMPT (not
    // merely optional): it never reaches bestVisibleFrameNear, and the check
    // above rejects the field outright if declared, so there is nothing to
    // require here for that case.
    if (metric.unit !== 's' && metric.baselinePhase === undefined && metric.visibility === undefined) {
      throw new Error(
        `${label}: metric "${metric.name}" has unit "${metric.unit}" but no visibility - ` +
          `computePhaseMetrics (pipeline/src/metrics.ts) requires a visibility signal for every ` +
          `metric whose unit is not "s" and has no baselinePhase.`,
      );
    }
    if (metric.measurableWhen !== undefined) {
      const gate = metric.measurableWhen;
      if (!declaredPhases.has(gate.phase) || !declaredSignals.has(gate.signal) || typeof gate.min !== 'number') {
        throw new Error(
          `${label}: metric "${metric.name}" measurableWhen must name a declared phase and frame signal and a numeric min, ` +
            `got ${JSON.stringify(gate)}`,
        );
      }
    }
    if (metric.tolerance.ceiling < metric.tolerance.tolerance) {
      throw new Error(
        `${label}: metric "${metric.name}" tolerance ceiling (${metric.tolerance.ceiling}) is ` +
          `below its tolerance (${metric.tolerance.tolerance}) - pipeline/src/diff.ts:46 enforces ` +
          `ceiling >= tolerance at runtime; fix the skill file instead of letting it throw there.`,
      );
    }
  }

  // `drillCatalog` is `unknown[]` on SkillDefinition - pipeline has no reason
  // to know coach's drill shape - and coachConfig.ts's `toCoachSkillConfig`
  // narrows it to `CoachDrillSpec[]` with a single bare cast. This is the
  // check that makes that cast true. Without it a drill missing `fixes`
  // type-checks at every layer and throws in coach/src/fallback.ts at
  // `d.fixes.some(...)`, mid-attempt, after the Claude call has already been
  // paid for - the same "fails three stages downstream" pattern every other
  // rule in this function exists to prevent.
  skill.drillCatalog.forEach((entry, i) => {
    const at = `${label}: drillCatalog[${i}]`;
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
      throw new Error(
        `${at} is not an object (got ${JSON.stringify(entry)}) - coach reads .name/.why/.how/.fixes off every drill.`,
      );
    }
    const drill = entry as Record<string, unknown>;
    for (const field of ['name', 'why', 'how'] as const) {
      if (typeof drill[field] !== 'string') {
        throw new Error(`${at} field "${field}" must be a string, got ${JSON.stringify(drill[field])}.`);
      }
    }
    if (!Array.isArray(drill.fixes) || !drill.fixes.every((fix) => typeof fix === 'string')) {
      throw new Error(
        `${at} field "fixes" must be an array of strings, got ${JSON.stringify(drill.fixes)} - ` +
          `coach/src/fallback.ts calls fixes.some(...) on it while picking a drill for a flawed metric.`,
      );
    }
    if (drill.side !== undefined && drill.side !== 'above' && drill.side !== 'below') {
      throw new Error(`${at} field "side" must be "above" or "below" when present, got ${JSON.stringify(drill.side)}.`);
    }
  });

  if (
    skill.referenceView !== undefined &&
    skill.referenceView !== 'coronal' &&
    skill.referenceView !== 'sagittal'
  ) {
    throw new Error(
      `${label}: referenceView must be "coronal" or "sagittal", got ${JSON.stringify(skill.referenceView)}. ` +
        'These are camera classifications from pipeline/src/cameraAngle.ts, not plain-English view names - a golf ' +
        'down-the-line clip is SAGITTAL, because the golfer stands side-on to the target and the shoulder line runs ' +
        'away from the camera in depth.',
    );
  }

  if (skill.displayReferenceLabel !== undefined && (typeof skill.displayReferenceLabel !== 'string' || skill.displayReferenceLabel.trim() === '')) {
    throw new Error(
      `${label}: displayReferenceLabel must be a non-empty video_clips.label, got ${JSON.stringify(skill.displayReferenceLabel)}. ` +
        'It names the reference clip the app shows beside the athlete; `npm run verify-reference-stills --workspace scripts` checks that the clip exists.',
    );
  }

  // checkReleaseIsRaise (pipeline/src/validity.ts) reads validity.armRaiseSignal
  // by name at analysis time with no fallback - a typo here currently only
  // surfaces as a runtime throw deep in attempt analysis. Catch it at load
  // time instead, same reasoning as the metric.signal/visibility checks above.
  if (skill.validity?.armRaiseSignal !== undefined && !declaredSignals.has(skill.validity.armRaiseSignal)) {
    throw new Error(
      `${label}: validity.armRaiseSignal "${skill.validity.armRaiseSignal}" is not declared ` +
        `(declared frame signals: ${[...declaredSignals].join(', ') || '(none)'})`,
    );
  }

  if (skill.validity?.facingCamera !== undefined && typeof skill.validity.facingCamera !== 'boolean') {
    throw new Error(`${label}: validity.facingCamera must be a boolean, got ${JSON.stringify(skill.validity.facingCamera)}`);
  }

  validateTracking(skill, label);

  return skill;
}

const TRACKED_OBJECT_NAME = /^[a-z][a-zA-Z0-9]*$/;

// The API copies tracking.objects into the tracker request and the pipeline
// reads object tracks keyed by name, so a malformed or duplicated entry would
// otherwise surface as a missing or overwritten track on the GPU server.
function validateTracking(skill: SkillDefinition, label: string): void {
  if (skill.tracking === undefined) return;
  const tracking: unknown = skill.tracking;
  if (typeof tracking !== 'object' || tracking === null || Array.isArray(tracking)) {
    throw new Error(`${label}: tracking must be an object with an "objects" array, got ${JSON.stringify(tracking)}`);
  }
  const objects: unknown = (tracking as { objects?: unknown }).objects;
  if (!Array.isArray(objects)) {
    throw new Error(`${label}: tracking.objects must be an array, got ${JSON.stringify(objects)}`);
  }
  const seen = new Set<string>();
  objects.forEach((entry: unknown, i) => {
    const at = `${label}: tracking.objects[${i}]`;
    const object = (typeof entry === 'object' && entry !== null ? entry : {}) as Record<string, unknown>;
    if (typeof object.name !== 'string' || !TRACKED_OBJECT_NAME.test(object.name)) {
      throw new Error(`${at}.name ${JSON.stringify(object.name)} must match ${TRACKED_OBJECT_NAME} (an identifier starting with a lowercase letter)`);
    }
    if (typeof object.prompt !== 'string' || object.prompt.trim() === '') {
      throw new Error(`${at}.prompt must be a non-empty string (the text the object tracker is given), got ${JSON.stringify(object.prompt)}`);
    }
    if (seen.has(object.name)) {
      throw new Error(`${label}: tracking.objects has a duplicate name "${object.name}" - object tracks are keyed by name`);
    }
    seen.add(object.name);
  });
}

import { describe, expect, it } from 'vitest';
import { loadSkill, listSkillIds, validateSkill } from '../src/load';

describe('skill registry', () => {
  it('lists the skills present on disk', () => {
    expect(listSkillIds()).toContain('basketball-free-throw');
  });

  it('loads a skill by id', () => {
    expect(loadSkill('basketball-free-throw').name).toBe('Basketball Free Throw');
  });

  // validateSkill checks that `fixes` is an array of STRINGS, not that each
  // string names a real metric. A typo therefore loads clean and then goes
  // silently unmatched in coach/src/fallback.ts's `d.fixes.some(...)`, so that
  // drill is simply never offered on the fallback path - no throw, no log.
  // Until that check exists, this pins the invariant across every skill on disk.
  it('every drill fixes a metric the skill actually declares', () => {
    for (const id of listSkillIds()) {
      const skill = loadSkill(id);
      const declared = new Set(skill.metrics.map((m) => m.name));
      for (const entry of skill.drillCatalog) {
        const drill = entry as { name: string; fixes: string[] };
        for (const fix of drill.fixes) {
          expect(declared, `${id}: drill "${drill.name}" fixes unknown metric "${fix}"`).toContain(fix);
        }
      }
    }
  });

  it('throws a pointed error for an unknown id', () => {
    expect(() => loadSkill('no-such-skill')).toThrow(/no skill file for "no-such-skill"/);
  });

  it('rejects a metric whose phase is not declared', () => {
    expect(() => validateSkill({
      ...loadSkill('basketball-free-throw'),
      metrics: [{ name: 'x', label: 'X', unit: 'deg', whyItMatters: 'test', phase: 'nope', signal: 'elbowAngle',
                  tolerance: { tolerance: 1, ceiling: 2, min: 0 } }],
    })).toThrow(/phase "nope" is not declared/);
  });

  it('rejects a directions block that declares only one side', () => {
    const s = loadSkill('basketball-free-throw');
    expect(() => validateSkill({
      ...s,
      metrics: [{ ...s.metrics[0]!, directions: { above: { label: 'More open' } } as never }],
    })).toThrow(/directions\.below\.label is missing/);
  });

  it('rejects an empty per-side whyItMatters instead of rendering a blank mechanism', () => {
    const s = loadSkill('basketball-free-throw');
    expect(() => validateSkill({
      ...s,
      metrics: [{ ...s.metrics[0]!, directions: { above: { label: 'More open', whyItMatters: ' ' }, below: { label: 'More closed' } } }],
    })).toThrow(/directions\.above\.whyItMatters is empty/);
  });

  // The bug directions exist for: a one-sided whyItMatters coached the wrong
  // side. Every tennis metric's two-sided fallback is one-sided prose, so both
  // of its sides must carry their own copy.
  it('gives every tennis metric its own mechanism copy for both sides', () => {
    for (const id of ['tennis-forehand', 'tennis-backhand-one-handed']) {
      for (const metric of loadSkill(id).metrics) {
        expect(metric.directions?.above.whyItMatters, `${id} ${metric.name} above`).toBeTruthy();
        expect(metric.directions?.below.whyItMatters, `${id} ${metric.name} below`).toBeTruthy();
      }
    }
  });

  it('rejects a tolerance whose ceiling is below its tolerance', () => {
    const s = loadSkill('basketball-free-throw');
    expect(() => validateSkill({
      ...s,
      metrics: [{ ...s.metrics[0]!, tolerance: { tolerance: 25, ceiling: 10, min: 0 } }],
    })).toThrow(/ceiling .* below .* tolerance/);
  });

  it('rejects a metric whose signal is not declared', () => {
    expect(() => validateSkill({
      ...loadSkill('basketball-free-throw'),
      metrics: [{ name: 'x', label: 'X', unit: 'deg', whyItMatters: 'test', phase: 'setup', signal: 'notASignal',
                  tolerance: { tolerance: 1, ceiling: 2, min: 0 } }],
    })).toThrow(/metric "x" signal "notASignal" is not declared/);
  });

  it('rejects a frame signal whose fn is not a known measurement', () => {
    expect(() => validateSkill({
      ...loadSkill('basketball-free-throw'),
      frameSignals: [{ name: 'wristY', fn: 'notAKnownFn' }],
    })).toThrow(/frameSignal "wristY" fn "notAKnownFn" is not a known measurement/);
  });

  it('rejects a phase whose strategy is not known', () => {
    expect(() => validateSkill({
      ...loadSkill('basketball-free-throw'),
      phases: [{ name: 'release', strategy: 'notAKnownStrategy' }],
    })).toThrow(/phase "release" strategy "notAKnownStrategy" is not a known strategy/);
  });

  it('rejects a non-"s"-unit metric with no visibility', () => {
    expect(() => validateSkill({
      ...loadSkill('basketball-free-throw'),
      metrics: [{ name: 'x', label: 'X', unit: 'deg', whyItMatters: 'test', phase: 'setup', signal: 'elbowAngle',
                  tolerance: { tolerance: 1, ceiling: 2, min: 0 } }],
    })).toThrow(/metric "x" has unit "deg" but no visibility/);
  });

  it('rejects a metric whose visibility is not a declared frame signal', () => {
    expect(() => validateSkill({
      ...loadSkill('basketball-free-throw'),
      metrics: [{ name: 'x', label: 'X', unit: 'deg', whyItMatters: 'test', phase: 'setup', signal: 'elbowAngle',
                  visibility: 'notASignal', tolerance: { tolerance: 1, ceiling: 2, min: 0 } }],
    })).toThrow(/metric "x" visibility "notASignal" is not declared/);
  });

  // computePhaseMetrics's baselinePhase branch (pipeline/src/metrics.ts) reads
  // both phase frames directly and never calls bestVisibleFrameNear, so a
  // baselinePhase metric is exempt from the "non-s-unit metrics need
  // visibility" rule above - not just optionally exempt, categorically so.
  it('accepts a baselinePhase metric with no visibility - it never reaches bestVisibleFrameNear', () => {
    expect(() => validateSkill({
      ...loadSkill('basketball-free-throw'),
      metrics: [{ name: 'x', label: 'X', unit: 'ratio', whyItMatters: 'test', phase: 'release', signal: 'elbowAngle',
                  baselinePhase: 'setup', tolerance: { tolerance: 1, ceiling: 2, min: -1 } }],
    })).not.toThrow();
  });

  // A baselinePhase metric that also declares visibility is not a harmless
  // no-op - it asserts a false thing (occlusion-aware nearby-frame search)
  // that categorically never runs for this metric shape. Rejected outright,
  // matching pipeline/src/skill.ts's updated doc comment on `visibility`.
  it('rejects a baselinePhase metric that also declares visibility, a categorically false claim', () => {
    expect(() => validateSkill({
      ...loadSkill('basketball-free-throw'),
      metrics: [{ name: 'x', label: 'X', unit: 'ratio', whyItMatters: 'test', phase: 'release', signal: 'elbowAngle',
                  baselinePhase: 'setup', visibility: 'armVisibility',
                  tolerance: { tolerance: 1, ceiling: 2, min: -1 } }],
    })).toThrow(/metric "x" declares both baselinePhase "setup" and visibility "armVisibility".*Remove "visibility" from this metric/);
  });

  describe('sampleRadiusSeconds', () => {
    const metric = (extra: Record<string, unknown>) => ({
      ...loadSkill('basketball-free-throw'),
      metrics: [{ name: 'x', label: 'X', unit: 'deg', whyItMatters: 'test', phase: 'release', signal: 'elbowAngle',
                  visibility: 'armVisibility', tolerance: { tolerance: 1, ceiling: 2, min: 0 }, ...extra }],
    });

    it('accepts a positive window on a single-frame metric', () => {
      expect(() => validateSkill(metric({ sampleRadiusSeconds: 1 / 30 }) as any)).not.toThrow();
    });

    it('rejects zero or a negative window', () => {
      expect(() => validateSkill(metric({ sampleRadiusSeconds: 0 }) as any)).toThrow(/sampleRadiusSeconds must be a positive/);
      expect(() => validateSkill(metric({ sampleRadiusSeconds: -0.1 }) as any)).toThrow(/sampleRadiusSeconds must be a positive/);
    });

    it('rejects it on a baselinePhase difference, where it would do nothing', () => {
      expect(() => validateSkill(metric({ sampleRadiusSeconds: 0.03, baselinePhase: 'setup', visibility: undefined }) as any))
        .toThrow(/declares sampleRadiusSeconds, which only applies to a single-frame reading/);
    });
  });

  it('rejects a referenceView that is neither coronal nor sagittal', () => {
    expect(() => validateSkill({
      ...loadSkill('basketball-free-throw'),
      referenceView: 'diagonal',
    } as any)).toThrow(/referenceView must be "coronal" or "sagittal", got "diagonal"/);
  });

  it('accepts a skill with no referenceView declared', () => {
    const { referenceView: _referenceView, ...rest } = loadSkill('basketball-free-throw');
    expect(() => validateSkill(rest as any)).not.toThrow();
  });

  it('accepts a declared referenceView of "coronal" or "sagittal"', () => {
    const skill = loadSkill('basketball-free-throw');
    expect(() => validateSkill({ ...skill, referenceView: 'coronal' })).not.toThrow();
    expect(() => validateSkill({ ...skill, referenceView: 'sagittal' })).not.toThrow();
  });

  it('rejects a validity.armRaiseSignal that is not a declared frame signal', () => {
    expect(() => validateSkill({
      ...loadSkill('basketball-free-throw'),
      validity: { armRaiseSignal: 'notASignal' },
    })).toThrow(/validity\.armRaiseSignal "notASignal" is not declared/);
  });

  it('accepts a skill whose validity.armRaiseSignal names a declared frame signal', () => {
    const skill = loadSkill('basketball-free-throw');
    expect(() => validateSkill({ ...skill, validity: { armRaiseSignal: 'wristY' } })).not.toThrow();
  });

  it('accepts a skill with no validity block at all', () => {
    const { validity: _validity, ...rest } = loadSkill('basketball-free-throw');
    expect(() => validateSkill(rest as any)).not.toThrow();
  });

  // Both real skill files satisfy these two checks today (latent until a
  // second phase vocabulary drifts) - coach/src/contract.ts's
  // groupDiffByPhase and app/lib/metricInfo.ts's copy both throw at
  // runtime, deep in a render or a Claude call, on exactly what these two
  // checks catch at load time instead. See docs/decisions/
  // 0016-skill-registry-verdict.md item 5.
  it('rejects a phaseOrder entry that is not a declared phases[].name', () => {
    expect(() => validateSkill({
      ...loadSkill('basketball-free-throw'),
      phaseOrder: ['setup', 'dip', 'release', 'followThrough', 'notAPhase'],
    })).toThrow(/phaseOrder names "notAPhase", which is not a declared phases\[\]\.name/);
  });

  it("rejects a metric whose phase is declared but missing from phaseOrder", () => {
    const skill = loadSkill('basketball-free-throw');
    expect(() => validateSkill({
      ...skill,
      // 'setup' is a real declared phase.name (so the earlier "phase is not
      // declared" check does not fire first) - just dropped from display
      // order, which is the gap this check closes.
      phaseOrder: skill.phaseOrder.filter((p) => p !== 'setup'),
    })).toThrow(/metric "elbowAngle" phase "setup" is not in the skill's phaseOrder/);
  });

  // `drillCatalog` is `unknown[]` on SkillDefinition (pipeline stays untyped
  // there on purpose), and coachConfig.ts's toCoachSkillConfig narrows it to
  // CoachDrillSpec[] with a bare cast. Nothing checked that cast was true
  // until now: a drill missing `fixes` type-checks everywhere and throws in
  // coach/src/fallback.ts at `d.fixes.some(...)`, mid-attempt. Both real
  // skill files already satisfy these checks (basketball's six drills carry
  // all four fields; golf's drillCatalog is []), so this is latent, not live.
  it('accepts every drill in the real skill files', () => {
    for (const id of listSkillIds()) {
      expect(() => loadSkill(id)).not.toThrow();
    }
  });

  it('rejects a drill that is not an object at all', () => {
    expect(() => validateSkill({
      ...loadSkill('basketball-free-throw'),
      drillCatalog: ['just a string'],
    })).toThrow(/drillCatalog\[0\] is not an object/);
  });

  it('rejects a drill missing a string "name"', () => {
    expect(() => validateSkill({
      ...loadSkill('basketball-free-throw'),
      drillCatalog: [{ why: 'w', how: 'h', fixes: ['elbowAngle'] }],
    })).toThrow(/drillCatalog\[0\] field "name" must be a string/);
  });

  it('rejects a drill missing a string "why"', () => {
    expect(() => validateSkill({
      ...loadSkill('basketball-free-throw'),
      drillCatalog: [{ name: 'Wall Form Shooting', how: 'h', fixes: ['elbowAngle'] }],
    })).toThrow(/drillCatalog\[0\] field "why" must be a string/);
  });

  it('rejects a drill missing a string "how"', () => {
    expect(() => validateSkill({
      ...loadSkill('basketball-free-throw'),
      drillCatalog: [{ name: 'Wall Form Shooting', why: 'w', fixes: ['elbowAngle'] }],
    })).toThrow(/drillCatalog\[0\] field "how" must be a string/);
  });

  // The one that actually crashes coach/src/fallback.ts's `d.fixes.some(...)`.
  it('rejects a drill with no "fixes" array', () => {
    expect(() => validateSkill({
      ...loadSkill('basketball-free-throw'),
      drillCatalog: [{ name: 'Wall Form Shooting', why: 'w', how: 'h' }],
    })).toThrow(/drillCatalog\[0\] field "fixes" must be an array of strings/);
  });

  it('rejects a "fixes" array holding a non-string', () => {
    expect(() => validateSkill({
      ...loadSkill('basketball-free-throw'),
      drillCatalog: [{ name: 'Wall Form Shooting', why: 'w', how: 'h', fixes: ['elbowAngle', 7] }],
    })).toThrow(/drillCatalog\[0\] field "fixes" must be an array of strings/);
  });

  it('reports the index of the offending drill, not always the first', () => {
    const skill = loadSkill('basketball-free-throw');
    expect(() => validateSkill({
      ...skill,
      drillCatalog: [skill.drillCatalog[0], { name: 'n', why: 'w', how: 'h' }],
    })).toThrow(/drillCatalog\[1\] field "fixes" must be an array of strings/);
  });

  it('accepts an empty drillCatalog - a skill may ship no drills yet', () => {
    expect(() => validateSkill({ ...loadSkill('basketball-free-throw'), drillCatalog: [] })).not.toThrow();
  });

  it('rejects a metric that does not declare whyItMatters', () => {
    const s = loadSkill('basketball-free-throw');
    const { whyItMatters, ...withoutIt } = s.metrics[0]!;
    expect(() => validateSkill({ ...s, metrics: [withoutIt as typeof s.metrics[0]] }))
      .toThrow(/does not declare whyItMatters/);
  });

  it('rejects a metric whose whyItMatters is blank', () => {
    const s = loadSkill('basketball-free-throw');
    expect(() => validateSkill({ ...s, metrics: [{ ...s.metrics[0]!, whyItMatters: '   ' }] }))
      .toThrow(/does not declare whyItMatters/);
  });

  describe('tracking', () => {
    const withTracking = (tracking: unknown) => ({ ...loadSkill('basketball-free-throw'), tracking } as any);

    it('accepts a skill with no tracking block', () => {
      const { tracking: _tracking, ...rest } = loadSkill('basketball-free-throw') as any;
      expect(() => validateSkill(rest)).not.toThrow();
    });

    it('accepts a well-formed tracking block', () => {
      expect(() => validateSkill(withTracking({ objects: [{ name: 'ball', prompt: 'tennis ball' }] }))).not.toThrow();
    });

    it('rejects duplicate object names', () => {
      expect(() => validateSkill(withTracking({
        objects: [{ name: 'ball', prompt: 'tennis ball' }, { name: 'ball', prompt: 'another ball' }],
      }))).toThrow(/skill "basketball-free-throw".*tracking\.objects.*duplicate name "ball"/);
    });

    it('rejects an empty prompt', () => {
      expect(() => validateSkill(withTracking({ objects: [{ name: 'ball', prompt: '  ' }] })))
        .toThrow(/tracking\.objects\[0\]\.prompt must be a non-empty string/);
    });

    it('rejects a name that is not an identifier', () => {
      expect(() => validateSkill(withTracking({ objects: [{ name: 'Tennis Ball', prompt: 'ball' }] })))
        .toThrow(/tracking\.objects\[0\]\.name "Tennis Ball" must match/);
    });

    it('rejects a tracking block whose objects is not an array', () => {
      expect(() => validateSkill(withTracking({ objects: 'ball' }))).toThrow(/tracking\.objects must be an array/);
    });

    it('rejects a null tracking block', () => {
      expect(() => validateSkill(withTracking(null))).toThrow(/skill "basketball-free-throw".*tracking must be an object/);
    });

    it('rejects a string tracking block', () => {
      expect(() => validateSkill(withTracking('ball'))).toThrow(/skill "basketball-free-throw".*tracking must be an object/);
    });

    it('rejects an array tracking block', () => {
      expect(() => validateSkill(withTracking([]))).toThrow(/skill "basketball-free-throw".*tracking must be an object/);
    });

    it('rejects a null entry in objects', () => {
      expect(() => validateSkill(withTracking({ objects: [null] }))).toThrow(/tracking\.objects\[0\]\.name/);
    });

    it('rejects a non-object entry in objects', () => {
      expect(() => validateSkill(withTracking({ objects: ['ball'] }))).toThrow(/tracking\.objects\[0\]\.name/);
    });

    it('rejects an empty-string name', () => {
      expect(() => validateSkill(withTracking({ objects: [{ name: '', prompt: 'ball' }] })))
        .toThrow(/tracking\.objects\[0\]\.name "" must match/);
    });

    it('rejects a name starting with a digit', () => {
      expect(() => validateSkill(withTracking({ objects: [{ name: '1ball', prompt: 'ball' }] })))
        .toThrow(/tracking\.objects\[0\]\.name "1ball" must match/);
    });

    it('accepts an empty objects array (track nothing)', () => {
      expect(() => validateSkill(withTracking({ objects: [] }))).not.toThrow();
    });

    it('both tennis skills track ball and racket', () => {
      for (const id of ['tennis-forehand', 'tennis-backhand-one-handed']) {
        expect(loadSkill(id).tracking?.objects, id).toEqual([
          { name: 'ball', prompt: 'tennis ball' },
          { name: 'racket', prompt: 'tennis racket' },
        ]);
      }
    });

    it('basketball and golf declare no tracking block yet', () => {
      for (const id of ['basketball-free-throw', 'golf-iron-swing']) {
        expect(loadSkill(id).tracking, id).toBeUndefined();
      }
    });
  });
});

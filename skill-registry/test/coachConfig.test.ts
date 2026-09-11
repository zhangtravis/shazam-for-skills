import { describe, it, expect } from 'vitest';
import { loadSkill } from '../src/load';
import { toCoachSkillConfig } from '../src/coachConfig';

describe('toCoachSkillConfig', () => {
  it('carries basketball phase order and metric metadata off the skill file', () => {
    const cfg = toCoachSkillConfig(loadSkill('basketball-free-throw'));
    expect(cfg.phaseOrder).toEqual(['setup', 'dip', 'release', 'followThrough']);
    expect(cfg.metrics.find((m) => m.name === 'elbowAngle')).toEqual({
      name: 'elbowAngle', label: 'Elbow angle', unit: 'deg',
      whyItMatters: "The shooting elbow's angle at setup sets where the ball starts its path. " +
        'Too open and the shot becomes a push from the chest; too closed and there is no room ' +
        'left to extend through the ball.',
    });
    // followThroughHold is the only unit:'s' metric - a good canary that
    // units come from the file rather than a hardcoded default.
    expect(cfg.metrics.find((m) => m.name === 'followThroughHold')?.unit).toBe('s');
    expect(cfg.metrics).toHaveLength(6);
  });

  it('carries golf, whose phases and metrics share nothing with basketball', () => {
    const cfg = toCoachSkillConfig(loadSkill('golf-iron-swing'));
    expect(cfg.phaseOrder).toEqual(['address', 'top', 'impact', 'finish']);
    expect(cfg.metrics.map((m) => m.name).sort()).toEqual(
      ['earlyExtension', 'handHeightAtTop', 'headSway', 'spineTilt', 'spineTiltAtImpact'],
    );
    expect(cfg.metrics.find((m) => m.name === 'spineTilt')?.unit).toBe('deg');
  });

  it('preserves the fields the coach already relied on', () => {
    const cfg = toCoachSkillConfig(loadSkill('basketball-free-throw'));
    expect(cfg.id).toBe('basketball-free-throw');
    expect(cfg.instructions.length).toBeGreaterThan(0);
    expect(cfg.drills.length).toBeGreaterThan(0);
    expect(cfg.drills[0]).toHaveProperty('fixes');
  });
});

import { describe, expect, it } from 'vitest';
import { deployPlan } from '../deployHosted';

const plan = deployPlan({ sha: 'abc1234', worktree: '/tmp/shazam-deploy-abc1234', projectRef: 'projref' });
const index = (label: string) => plan.findIndex((step) => step.label.includes(label));

describe('deployPlan', () => {
  // The hazard this exists for: bundling a shared checkout's uncommitted work.
  it('builds and deploys only from a worktree of the given commit', () => {
    expect(plan[0]).toMatchObject({ where: 'checkout', command: 'git', args: ['worktree', 'add', '--detach', '/tmp/shazam-deploy-abc1234', 'abc1234'] });
    expect(plan.slice(1).every((step) => step.where === 'worktree')).toBe(true);
  });

  it('touches production only after every gate, the build and the Deno check pass', () => {
    const firstProduction = plan.findIndex((step) => step.production);
    for (const label of ['pipeline tests', 'api tests', 'worker tests', 'supabase-client tests', 'STATE.md', 'build edge', 'verify bundles in Deno']) {
      expect(index(label), label).toBeGreaterThan(0);
      expect(index(label), label).toBeLessThan(firstProduction);
    }
  });

  it('migrates before deploying functions, and verifies after', () => {
    expect(index('apply hosting migrations')).toBeLessThan(index('deploy api and coach-worker'));
    expect(index('end-to-end acceptance')).toBeGreaterThan(index('deploy api and coach-worker'));
    expect(plan[index('end-to-end acceptance')]!.env).toEqual({ HOSTED_API_URL: 'https://projref.supabase.co/functions/v1/api' });
  });

  it('deploys to the linked project explicitly', () => {
    expect(plan[index('deploy api and coach-worker')]!.args).toEqual(['functions', 'deploy', 'api', 'coach-worker', '--project-ref', 'projref', '--use-api']);
  });
});

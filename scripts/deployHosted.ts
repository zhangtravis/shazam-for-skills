// Deploys the hosted backend from the pushed `origin/main`, never from this
// checkout. DRY RUN BY DEFAULT: prints the plan.
//
//   npm run deploy-hosted --workspace scripts             # show the plan
//   npm run deploy-hosted --workspace scripts -- --apply  # run it
//
// `--allow-reference-drift <skill,...>` exempts only the named skills from the
// reference-phase gate, for skills knowingly awaiting re-curation.
//
// `supabase functions deploy` bundles whatever files are on disk. Two agent
// sessions share this checkout, so a deploy from it can ship someone's
// uncommitted work - on 2026-09-14 the working tree held another session's
// half-finished pipeline/ edits at deploy time. This builds a fresh worktree
// of the pushed commit instead, runs the gates there, and only then touches
// production: migrations, functions, the end-to-end acceptance run, and the
// usage budgets. Every step stops the deploy on failure.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export interface DeployStep {
  label: string;
  command: string;
  args: string[];
  /** 'checkout' is this repository; 'worktree' is the clean copy being deployed. */
  where: 'checkout' | 'worktree';
  env?: Record<string, string>;
  /** Touches production. */
  production?: boolean;
  /** Prints its result without stopping the deploy. */
  reportOnly?: boolean;
  /** Extra attempts, only for steps that are safe to repeat. */
  retries?: number;
}

export function deployPlan(options: { sha: string; worktree: string; projectRef: string; allowDriftSkills?: string[] }): DeployStep[] {
  const { sha, worktree, projectRef, allowDriftSkills = [] } = options;
  const apiUrl = `https://${projectRef}.supabase.co/functions/v1/api`;
  return [
    { label: 'create a clean worktree of the pushed commit', command: 'git', args: ['worktree', 'add', '--detach', worktree, sha], where: 'checkout' },
    { label: 'install exactly the lockfile', command: 'npm', args: ['ci', '--no-audit', '--no-fund'], where: 'worktree' },
    { label: 'gate: pipeline tests', command: 'npm', args: ['test', '--workspace', 'pipeline'], where: 'worktree' },
    { label: 'gate: api tests', command: 'npm', args: ['test', '--workspace', 'api'], where: 'worktree' },
    { label: 'gate: worker tests', command: 'npm', args: ['test', '--workspace', 'workers'], where: 'worktree' },
    { label: 'gate: supabase-client tests', command: 'npm', args: ['test', '--workspace', 'supabase-client'], where: 'worktree' },
    { label: 'gate: STATE.md checks', command: 'npm', args: ['run', 'check-state', '--workspace', 'scripts'], where: 'worktree' },
    { label: 'build edge bundles', command: 'npm', args: ['run', 'build-edge', '--workspace', 'scripts'], where: 'worktree' },
    { label: 'verify bundles in Deno', command: 'npx', args: ['--yes', 'deno', 'run', '--no-config', '--allow-env', '--allow-read', 'scripts/edge/verifyRuntime.ts'], where: 'worktree' },
    // The api re-derives every attempt's phases with the code being deployed
    // and diffs them against bands built from STORED reference phases. If
    // this code moves those phases, deploying it before re-analysis scores
    // live attempts against the wrong instrument - which happened 2026-09-15.
    {
      label: `gate: stored reference phases match this code${allowDriftSkills.length > 0 ? ` (drift allowed only for ${allowDriftSkills.join(', ')})` : ''}`,
      command: 'npm',
      args: ['run', 'verify-reference-phases', '--workspace', 'scripts', '--', '--fail-on-drift', ...(allowDriftSkills.length > 0 ? ['--allow-drift', allowDriftSkills.join(',')] : [])],
      where: 'worktree',
    },
    // Every skill's primary reference stills exist and show the current key
    // frames - a re-analysis without a re-render leaves the app drawing rings
    // from new frames over old images.
    { label: 'gate: reference stills exist and match their key frames', command: 'npm', args: ['run', 'verify-reference-stills', '--workspace', 'scripts'], where: 'worktree' },
    // Idempotent (each migration is skipped once recorded). Retried because the
    // CLI's per-invocation temp login role can fail auth when another session
    // runs the CLI at the same moment (seen 2026-09-15).
    { label: 'apply hosting migrations', command: 'node', args: ['--import', 'tsx', 'scripts/hostingMigrations.ts', '--apply'], where: 'worktree', production: true, retries: 2 },
    { label: 'deploy api and coach-worker', command: 'supabase', args: ['functions', 'deploy', 'api', 'coach-worker', '--project-ref', projectRef, '--use-api'], where: 'worktree', production: true },
    { label: 'end-to-end acceptance against production', command: 'node', args: ['--import', 'tsx', 'scripts/hostedAcceptance.ts'], where: 'worktree', env: { HOSTED_API_URL: apiUrl }, production: true },
    // Report only: a budget can be over for reasons this deploy cannot fix
    // (rows written before a fix), so it informs rather than fails.
    { label: 'usage budgets (report only)', command: 'node', args: ['--import', 'tsx', 'scripts/supabaseUsage.ts'], where: 'worktree', reportOnly: true },
  ];
}

function run(step: DeployStep, cwd: string): void {
  console.log(`\n==> ${step.label}\n    ${[step.command, ...step.args].join(' ')}`);
  for (let attempt = 0; ; attempt++) {
    try {
      execFileSync(step.command, step.args, { cwd, stdio: 'inherit', env: { ...process.env, ...step.env } });
      return;
    } catch (error) {
      if (attempt < (step.retries ?? 0)) {
        console.warn(`    retrying "${step.label}" in 10s (attempt ${attempt + 2} of ${(step.retries ?? 0) + 1})`);
        execFileSync('sleep', ['10']);
        continue;
      }
      if (step.reportOnly) {
        console.warn(`    (continuing: ${step.label} reported a problem)`);
        return;
      }
      throw Object.assign(new Error(`deploy stopped at "${step.label}"`), { cause: error });
    }
  }
}

async function main(): Promise<void> {
  const checkout = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const projectRef = fs.readFileSync(path.join(checkout, 'supabase/.temp/project-ref'), 'utf8').trim();
  execFileSync('git', ['fetch', 'origin', 'main'], { cwd: checkout, stdio: 'inherit' });
  const sha = execFileSync('git', ['rev-parse', 'origin/main'], { cwd: checkout, encoding: 'utf8' }).trim();
  const worktree = path.join(os.tmpdir(), `shazam-deploy-${sha.slice(0, 7)}`);
  const driftFlag = process.argv.indexOf('--allow-reference-drift');
  const allowDriftSkills = driftFlag === -1 ? [] : (process.argv[driftFlag + 1] ?? '').split(',').filter(Boolean);
  const plan = deployPlan({ sha, worktree, projectRef, allowDriftSkills });

  console.log(`Deploying origin/main ${sha.slice(0, 7)} to project ${projectRef}:`);
  plan.forEach((step, i) => console.log(`  ${String(i + 1).padStart(2)}. ${step.production ? '[production] ' : ''}${step.label}`));
  if (!process.argv.includes('--apply')) {
    console.log('\nDry run. Re-run with --apply to deploy.');
    return;
  }

  const [createWorktree, ...inWorktree] = plan;
  run(createWorktree!, checkout);
  try {
    // Both are gitignored: the Supabase link (migrations, usage report) and
    // scripts/.env (the reference-phase gate reads stored landmarks). The
    // worktree, and these copies, are removed below.
    fs.cpSync(path.join(checkout, 'supabase/.temp'), path.join(worktree, 'supabase/.temp'), { recursive: true });
    fs.copyFileSync(path.join(checkout, 'scripts/.env'), path.join(worktree, 'scripts/.env'));
    for (const step of inWorktree) run(step, worktree);
    console.log(`\nDeployed ${sha.slice(0, 7)}.`);
  } finally {
    execFileSync('git', ['worktree', 'remove', '--force', worktree], { cwd: checkout, stdio: 'inherit' });
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}

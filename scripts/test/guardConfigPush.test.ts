/**
 * Tests the Claude Code PreToolUse hook at `.claude/hooks/guard-config-push.sh`,
 * which refuses `supabase config push` unless it is run in the one form that is
 * actually a preview.
 *
 * Worth testing rather than trusting: the guard has already failed twice in
 * ways that only a matrix catches. `grep -o` exiting 1 on no match, combined
 * with `set -e`, made a BARE push fail open - the most dangerous input of all.
 * A later attempt to split the command on `;`/`&&` used escapes BSD sed and tr
 * do not honour, which silently stopped matching `cd app && supabase ...`.
 * Both passed a casual eyeball.
 *
 * The phrase is assembled from a constant rather than written inline anywhere a
 * shell sees it: the hook inspects raw command text, so a literal test payload
 * in a Bash invocation blocks itself. Inside this file it is only ever data.
 */
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const hook = path.join(root, '.claude/hooks/guard-config-push.sh');

const PUSH = 'supabase config push';
const DECLINE_ALL = "printf 'n\\nn\\nn\\nn\\n' | ";
const DECLINE_ONE = "printf 'n\\n' | ";

type Decision = 'allow' | 'deny';

/** Runs the hook exactly as the harness does: payload on stdin, decision on
 * stdout. A non-zero exit is its own failure - a hook that errors does not
 * block anything, so "crashed" must never be read as "allowed". */
function decide(command: string | undefined): Decision {
  const payload = JSON.stringify({ tool_input: command === undefined ? {} : { command } });
  const stdout = execFileSync(hook, { input: payload, encoding: 'utf8' });
  if (stdout.trim() === '') return 'allow';
  return JSON.parse(stdout).hookSpecificOutput.permissionDecision as Decision;
}

describe('supabase config push guard', () => {
  it.each([
    ['an unrelated command', 'npm test --workspace pipeline'],
    ['a grep that only mentions the phrase', `grep -rn "${PUSH}" docs/`],
    ['an echo that only mentions the phrase', `echo do not run ${PUSH}`],
    ['a different supabase subcommand', 'supabase functions deploy api --project-ref abc'],
    ['db push, which is a different command', 'supabase db push --project-ref abc'],
    ['the safe preview form', `${DECLINE_ALL}${PUSH} --project-ref abc --agent no`],
    ['the safe form with surplus declines', `printf 'n\\nn\\nn\\nn\\nn\\nn\\n' | ${PUSH} --agent no`],
  ])('allows %s', (_name, command) => {
    expect(decide(command)).toBe('allow');
  });

  it('allows a payload with no command at all', () => {
    expect(decide(undefined)).toBe('allow');
  });

  it.each([
    ['a bare push', PUSH],
    ['a push with --yes', `${PUSH} --project-ref abc --yes`],
    ['a push after &&', `cd app && ${PUSH} --project-ref abc`],
    ['a push after ;', `ls ; ${PUSH}`],
    ['a push on its own line', `ls\n${PUSH}`],
    ['a push after a pipe', `true | ${PUSH}`],
    ['a push written with odd whitespace', 'supabase  config   push --project-ref abc'],
    ['a push behind an environment assignment', `SUPABASE_ACCESS_TOKEN=x ${PUSH}`],
    // The real incident: one `n` piped in, believed to be a dry run. It answered
    // the first service prompt and let the rest reach EOF, which means yes.
    ['a single piped decline', `${DECLINE_ONE}${PUSH} --project-ref abc`],
    ['a single decline even with --agent no', `${DECLINE_ONE}${PUSH} --project-ref abc --agent no`],
    // Without --agent no the CLI never prompts at all, so the declines are inert.
    ['four declines but agent auto-detection left on', `${DECLINE_ALL}${PUSH} --project-ref abc`],
  ])('denies %s', (_name, command) => {
    expect(decide(command)).toBe('deny');
  });

  it('explains the safe form when it denies', () => {
    const payload = JSON.stringify({ tool_input: { command: PUSH } });
    const reason = JSON.parse(execFileSync(hook, { input: payload, encoding: 'utf8' }))
      .hookSpecificOutput.permissionDecisionReason as string;
    expect(reason).toContain('--agent no');
    expect(reason).toContain('0019');
  });
});

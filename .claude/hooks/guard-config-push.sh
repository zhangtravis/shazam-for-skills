#!/usr/bin/env bash
#
# Refuses `supabase config push` unless it is run in the one form that is
# actually a preview.
#
# Why this exists: on 2026-09-11 a single `printf 'n\n' | supabase config push`,
# believed to be a dry run, rewrote the live project. Two things make the
# command dangerous in a way reading the docs does not prevent:
#
#   1. The CLI detects agent execution (`--agent auto`, the default) and applies
#      with no prompt at all.
#   2. Even with `--agent no`, each service prompt is `[Y/n]`, so a prompt that
#      reaches end of file answers YES. Piping a single `n` protects only the
#      first service - which is exactly how the Auth settings got pushed.
#
# It also pushes every setting it manages, using the CLI's local-development
# default for any key `supabase/config.toml` omits. See ADR 0019 and
# docs/DEPLOYMENT.md § Deployment sequence step 3.
#
# Safe form, and the only one allowed through:
#   printf 'n\nn\nn\nn\n' | supabase config push --project-ref <ref> --agent no
#
# To actually push after reading the diff, answer the prompts yourself in an
# interactive shell (`! supabase config push --agent no` from the Claude Code
# prompt), which is a deliberate act rather than a side effect of a tool call.
set -euo pipefail

payload=$(cat)
command=$(printf '%s' "$payload" | jq -r '.tool_input.command // ""')

# Anything that is not a config push is none of this hook's business.
#
# The phrase has to sit in COMMAND position - at the start, or after a pipe,
# semicolon, &&, || or newline - not merely appear somewhere in the string.
# Otherwise `grep 'supabase config push' docs/` and any test that feeds the
# phrase as data get blocked too, and a PreToolUse deny cannot be approved
# away. Flexible whitespace, so `supabase  config   push` is still caught.
# One anchored pattern rather than splitting the string: BSD sed and tr do not
# honour the escapes that a split needs, and a half-working split silently
# stopped matching `... && supabase config push`, which is the opposite of
# what this hook is for. `[;&|]` covers `;`, `&&` and `||` by their last
# character; grep anchors `^` per line, so a newline-separated command works
# too. The optional group allows `VAR=value supabase config push`.
if ! printf '%s' "$command" \
  | grep -Eq '(^|[;&|])[[:space:]]*([A-Za-z_][A-Za-z0-9_]*=[^[:space:]]*[[:space:]]+)*supabase[[:space:]]+config[[:space:]]+push'; then
  exit 0
fi

# `--agent no` restores the prompts; the piped declines answer them. Four is
# the number of services this project's push walks (api, db, auth, storage);
# requiring at least four means a surplus is fine and a single `n` is not.
# `|| true` matters: grep exits 1 when it matches nothing, and with `set -e`
# plus `pipefail` that killed this script before it could deny - so a bare
# `supabase config push`, the most dangerous input, failed OPEN.
declines=$(printf '%s' "$command" | grep -o 'n\\n' | wc -l | tr -d ' ' || true)
if printf '%s' "$command" | grep -q -- '--agent no' && [ "$declines" -ge 4 ]; then
  exit 0
fi

jq -n '{
  hookSpecificOutput: {
    hookEventName: "PreToolUse",
    permissionDecision: "deny",
    permissionDecisionReason: (
      "Blocked: `supabase config push` is not a preview and is not safe to run this way.\n\n" +
      "It pushes EVERY setting it manages, using the CLI local-development default for any key supabase/config.toml omits, and it auto-applies for agents (--agent auto). Even with --agent no, a service prompt that hits EOF answers YES, so a single piped n only protects the first service. This already rewrote the live project once - see docs/decisions/0019-queue-access-without-postgrest-schema-exposure.md.\n\n" +
      "To PREVIEW, decline every service prompt:\n" +
      "  printf '"'"'n\\nn\\nn\\nn\\n'"'"' | supabase config push --project-ref <ref> --agent no\n\n" +
      "To APPLY after reading that diff, run it yourself from the Claude Code prompt with a leading ! and answer the prompts, or change one field through the Management API instead."
    )
  }
}'

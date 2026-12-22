#!/usr/bin/env bash
# Stop hook: Claude may only finish when the checks pass:
# - in a factory with a project: the approved profile checks of each ticket worktree
#   with changes, plus `make check` if the factory's own files changed;
# - in the template (no project.yaml): `make check`.
#
# - Exit 0: allow the stop.
# - Exit 2: block the stop; stderr goes back to Claude, which must fix it.
#
# Loop safety: Claude Code sets stop_hook_active=true when Claude is already
# continuing because of this hook. We count those consecutive blocks per
# session and give up after budgets.max_fix_rounds (default 3), at which point
# CLAUDE.md tells the agent to stop and summarise on the ticket (circuit breaker).
set -uo pipefail

input="$(cat)"
field() { node -e 'let d="";process.stdin.on("data",c=>d+=c).on("end",()=>{try{const v=JSON.parse(d)[process.argv[1]];process.stdout.write(v===undefined?"":String(v))}catch{}})' "$1" <<<"$input"; }

active="$(field stop_hook_active)"
session="$(field session_id)"
root="${CLAUDE_PROJECT_DIR:-$(git rev-parse --show-toplevel)}"
cd "$root" || exit 0

# Read-only runs change nothing, so there is nothing to check: the Factory UI's chat sets
# this for the runs it starts with Edit, Write and Bash denied (tools/factory-ui/server/chat.ts).
if [[ "${FACTORY_READ_ONLY_RUN:-}" == "1" ]]; then exit 0; fi

state_dir="$root/.factory/stop-hook"
mkdir -p "$state_dir"
counter="$state_dir/${session:-unknown}.count"

hook_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
max_rounds="$(node "$hook_dir/../../scripts/factory/config.ts" get budgets.max_fix_rounds 2>/dev/null)"
max_rounds="${max_rounds:-3}"

if [[ "$active" == "true" ]]; then
  rounds=$(( $(cat "$counter" 2>/dev/null || echo 0) + 1 ))
else
  rounds=1
fi
echo "$rounds" > "$counter"

if (( rounds > max_rounds )); then
  rm -f "$counter"
  echo "stop-check: make check still failing after $max_rounds rounds; allowing stop. Follow the circuit-breaker rule in CLAUDE.md." >&2
  exit 0
fi

log="$state_dir/${session:-unknown}.log"
# The factory's own files changed (anything tracked or new outside workspace/ and .factory/)?
factory_changed() { [[ -n "$(git status --porcelain --untracked-files=normal -- . ':!workspace' ':!.factory' 2>/dev/null)" ]]; }
run_checks() {
  if [[ -f project.yaml ]]; then
    node scripts/factory/workspace.ts check || return 1
    if factory_changed; then make check || return 1; fi
  else
    make check
  fi
}
if [[ -f project.yaml ]]; then what="the repo checks"; else what="make check"; fi
if run_checks >"$log" 2>&1; then
  rm -f "$counter" "$log"
  exit 0
fi

{
  echo "$what FAILED (round $rounds of $max_rounds). Fix the cause, then finish again."
  echo "Do not weaken, skip or delete tests to make this pass."
  echo "--- last 80 lines of $what ---"
  tail -n 80 "$log"
} >&2
exit 2

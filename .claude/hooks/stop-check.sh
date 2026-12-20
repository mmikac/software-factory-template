#!/usr/bin/env bash
# Stop hook: Claude may only finish when the checks pass: `make check` for the hub,
# or the profile checks of each changed ticket worktree in a project session.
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

state_dir="$root/.factory/stop-hook"
mkdir -p "$state_dir"
counter="$state_dir/${session:-unknown}.count"

max_rounds="$(sed -n 's/^[[:space:]]*max_fix_rounds:[[:space:]]*\([0-9][0-9]*\).*/\1/p' factory.config.yaml 2>/dev/null | head -1)"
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
# A project session checks the ticket worktrees it changed (each repo's approved
# profile `check`); a hub session checks the hub itself.
if [[ -n "${FACTORY_PROJECT:-}" ]]; then
  what="the repo checks"
  check_cmd=(node scripts/factory/workspace.ts check "$FACTORY_PROJECT")
else
  what="make check"
  check_cmd=(make check)
fi
if "${check_cmd[@]}" >"$log" 2>&1; then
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

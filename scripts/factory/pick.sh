#!/usr/bin/env bash
# make pick T=<TICKET-ID> [P=<project>]
# Runs `/pick <ID>` headless for one project, with the budget from factory.config.yaml:
#   1. finds the project (P, else the ticket's key, else the only linked project)
#   2. refuses to start if the ticket's circuit breaker is open
#   3. caps the run at budgets.max_turns_per_step (--max-turns)
#   4. records token usage afterwards, which may open the breaker
# The Phase 2 dispatcher will do the same in a loop; in Phase 1 you can also
# start Claude Code for the project and type `/pick <ID>`.
set -euo pipefail
id="${1:?usage: pick.sh <TICKET-ID> [project]}"
cd "$(git rev-parse --show-toplevel)"
here="scripts/factory"
# shellcheck source=project-env.sh
source "$here/project-env.sh"
factory_project "${2:-}" "$id"

if [[ -z "$FACTORY_PROJECT" ]]; then
  # A ticket on the hub itself: run in its worktree if one exists.
  # shellcheck source=../worktree/lib.sh
  source scripts/worktree/lib.sh
  wt="$(wt_root)/$(printf '%s' "$id" | tr '[:lower:]' '[:upper:]')"
  if [[ -d "$wt" ]]; then
    echo "pick: using worktree $wt"
    cd "$wt"
  fi
fi

node "$here/budget.ts" check "$id"
max_turns="$(node "$here/config.ts" get budgets.max_turns_per_step 2>/dev/null || echo 60)"

mkdir -p .factory/runs
out=".factory/runs/${id}-$(date -u +%Y%m%dT%H%M%SZ).json"
echo "pick: running /pick ${id}${FACTORY_PROJECT:+ in project $FACTORY_PROJECT} (max ${max_turns} turns) -> ${out}"
set +e
"$here/with-env.sh" claude -p "/pick ${id}" \
  ${CLAUDE_PROJECT_ARGS[@]+"${CLAUDE_PROJECT_ARGS[@]}"} \
  --max-turns "$max_turns" \
  --output-format json \
  --permission-mode acceptEdits >"$out"
status=$?
set -e

node "$here/budget.ts" record-json "$id" "$out" --step pick || true
node -e 'const j=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));console.log(j.result??"")' "$out" 2>/dev/null || true
exit "$status"

#!/usr/bin/env bash
# make pick T=<TICKET-ID>
# Runs `/pick <ID>` headless, with the factory's budget:
#   1. checks the ticket is on this factory's board
#   2. refuses to start if the ticket's circuit breaker is open
#   3. caps the run at budgets.max_turns_per_step (--max-turns)
#   4. records token usage afterwards, which may open the breaker
# The Phase 2 dispatcher will do the same in a loop; in Phase 1 you can also
# run make claude and type `/pick <ID>`.
set -euo pipefail
id="${1:?usage: pick.sh <TICKET-ID>}"
cd "$(git rev-parse --show-toplevel)"
here="scripts/factory"
# shellcheck source=project-env.sh
source "$here/project-env.sh"
factory_env "$id" --require-project

node "$here/budget.ts" check "$id"
max_turns="$(node "$here/config.ts" get budgets.max_turns_per_step 2>/dev/null || echo 60)"

mkdir -p .factory/runs
out=".factory/runs/${id}-$(date -u +%Y%m%dT%H%M%SZ).json"
echo "pick: running /pick ${id} (max ${max_turns} turns) -> ${out}"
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

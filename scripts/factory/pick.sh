#!/usr/bin/env bash
# make pick T=<TICKET-ID>
# Runs `/pick <ID>` headless with the budget from factory.config.yaml:
#   1. refuses to start if the ticket's circuit breaker is open
#   2. caps the run at budgets.max_turns_per_step (--max-turns)
#   3. records token usage afterwards, which may open the breaker
# The Phase 2 dispatcher will do the same in a loop; in Phase 1 you can also
# simply type `/pick <ID>` in an interactive Claude Code session.
set -euo pipefail
id="${1:?usage: pick.sh <TICKET-ID>}"
cd "$(git rev-parse --show-toplevel)"

# Execution must happen inside the ticket's worktree: if one exists, run there.
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=../worktree/lib.sh
source "$here/../worktree/lib.sh"
wt="$(wt_root)/$(printf '%s' "$id" | tr '[:lower:]' '[:upper:]')"
if [[ -d "$wt" && "$(pwd)" != "$wt" ]]; then
  echo "pick: using worktree $wt"
  cd "$wt"
fi

node scripts/factory/budget.ts check "$id"
max_turns="$(node -e 'const {parse}=require("yaml");const c=parse(require("fs").readFileSync("factory.config.yaml","utf8"));console.log(c.budgets?.max_turns_per_step??60)')"

mkdir -p .factory/runs
out=".factory/runs/${id}-$(date -u +%Y%m%dT%H%M%SZ).json"
echo "pick: running /pick ${id} (max ${max_turns} turns) -> ${out}"
set +e
"$here/with-env.sh" claude -p "/pick ${id}" \
  --max-turns "$max_turns" \
  --output-format json \
  --permission-mode acceptEdits >"$out"
status=$?
set -e

node scripts/factory/budget.ts record-json "$id" "$out" --step pick || true
node -e 'const j=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));console.log(j.result??"")' "$out" 2>/dev/null || true
exit "$status"

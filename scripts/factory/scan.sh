#!/usr/bin/env bash
# make scan [P=<project>] [R=repo,repo]: run /scan headless for one project.
# Same project rules as make claude (P optional with one project).
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"
here="scripts/factory"
# shellcheck source=project-env.sh
source "$here/project-env.sh"
factory_project "${1:-}" ""
if [[ -z "$FACTORY_PROJECT" ]]; then
  echo "scan: no project linked yet. Run: make add-project" >&2
  exit 2
fi
max_turns="$(node "$here/config.ts" get budgets.max_turns_per_step 2>/dev/null || echo 60)"
mkdir -p .factory/runs
out=".factory/runs/scan-${FACTORY_PROJECT}-$(date -u +%Y%m%dT%H%M%SZ).json"
echo "scan: running /scan ${2:-} in project $FACTORY_PROJECT (max ${max_turns} turns) -> ${out}"
"$here/with-env.sh" claude -p "/scan ${2:-}" \
  ${CLAUDE_PROJECT_ARGS[@]+"${CLAUDE_PROJECT_ARGS[@]}"} \
  --max-turns "$max_turns" --output-format json --permission-mode acceptEdits >"$out"
node -e 'const j=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));console.log(j.result??"")' "$out" 2>/dev/null || true

#!/usr/bin/env bash
# make scan [R=repo,repo]: run /scan headless; the scout proposes repo profiles as a PR.
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"
here="scripts/factory"
# shellcheck source=project-env.sh
source "$here/project-env.sh"
factory_env "" --require-project
max_turns="$(node "$here/config.ts" get budgets.max_turns_per_step 2>/dev/null || echo 60)"
mkdir -p .factory/runs
out=".factory/runs/scan-$(date -u +%Y%m%dT%H%M%SZ).json"
claude -p "/scan ${1:-}" \
  ${CLAUDE_PROJECT_ARGS[@]+"${CLAUDE_PROJECT_ARGS[@]}"} \
  --max-turns "$max_turns" --output-format stream-json --verbose --permission-mode acceptEdits \
  | node "$here/scan-progress.ts" "$out" "${1:-}"

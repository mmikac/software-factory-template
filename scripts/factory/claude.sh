#!/usr/bin/env bash
# make claude [T=<ticket>]: start Claude Code in this factory, with its project's
# MCP servers (tracker, graph, extras) and keys from .env. Before make init it
# starts plain Claude Code on the factory itself (to work on the template).
# Extra arguments are passed to claude.
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"
# shellcheck source=project-env.sh
source scripts/factory/project-env.sh
factory_env "${1:-}"
shift $(( $# < 1 ? $# : 1 ))

if [[ -f project.yaml ]]; then
  echo "claude: $(node scripts/factory/project.ts show | head -1)"
else
  echo "claude: no project yet (make init); working on the factory itself"
fi
# ${arr[@]+...}: an empty array under set -u fails in macOS's bash 3.2.
exec scripts/factory/with-env.sh claude ${CLAUDE_PROJECT_ARGS[@]+"${CLAUDE_PROJECT_ARGS[@]}"} "$@"

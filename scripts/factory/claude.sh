#!/usr/bin/env bash
# make claude [P=<project>] [T=<ticket>]: start Claude Code for one project.
#   P given        that project
#   T given        the project whose board key matches the ticket (SHOP-12 -> SHOP)
#   neither        the only linked project; with none linked, the hub itself
# Extra arguments are passed to claude.
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"
# shellcheck source=project-env.sh
source scripts/factory/project-env.sh
factory_project "${1:-}" "${2:-}"
shift $(( $# < 2 ? $# : 2 ))

if [[ -n "$FACTORY_PROJECT" ]]; then
  echo "claude: project $FACTORY_PROJECT"
else
  echo "claude: no project linked yet (make add-project); working on the hub itself"
fi
# ${arr[@]+...}: an empty array under set -u fails in macOS's bash 3.2.
exec scripts/factory/with-env.sh claude ${CLAUDE_PROJECT_ARGS[@]+"${CLAUDE_PROJECT_ARGS[@]}"} "$@"

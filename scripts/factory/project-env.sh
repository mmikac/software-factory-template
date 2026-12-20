#!/usr/bin/env bash
# Shared by claude.sh and pick.sh. Source, don't execute.
#
#   factory_project <project-or-empty> <ticket-or-empty>
#
# Resolves the project (P given; else the ticket's key; else the only linked
# project) and sets:
#   FACTORY_PROJECT       exported; the hooks and /pick read it ("" = the hub itself)
#   FACTORY_TICKET        exported; the ticket given, if any (agent log)
#   CLAUDE_PROJECT_ARGS   only this project's MCP servers, and its workspace
# so a session sees one project's board, repos and graph, never another's.

factory_project() {
  local p ws
  p="$(node scripts/factory/projects.ts resolve ${1:+--project "$1"} ${2:+--ticket "$2"} --allow-none)" || exit 2
  export FACTORY_PROJECT="$p"
  export FACTORY_TICKET="${2:-}"   # for the agent log (Factory UI)
  CLAUDE_PROJECT_ARGS=()
  if [[ -n "$p" ]]; then
    ws="$(node scripts/factory/projects.ts workspace "$p")"
    mkdir -p "$ws"
    export FACTORY_GRAPH="$ws/.graph/graph.json"   # read by the project's graph MCP server (make graph)
    CLAUDE_PROJECT_ARGS=(--mcp-config "projects/$p/.mcp.json" --strict-mcp-config --add-dir "$ws")
  fi
}

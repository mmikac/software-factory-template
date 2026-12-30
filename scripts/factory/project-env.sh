#!/usr/bin/env bash
# The environment of claude.sh. Source, don't execute.
#
#   factory_env <ticket-or-empty>
#
# One factory serves one project (docs/adr/0010). Sets:
#   FACTORY_TICKET        exported; the ticket given, if any
#   FACTORY_GRAPH         exported; the code graph the graph MCP server reads (make graph)
#   CLAUDE_PROJECT_ARGS   the factory's MCP servers (.mcp.json; no graph when it is off), and only those

factory_env() {
  # An agent never gets the tracker's keys, even when your shell exports them.
  unset LINEAR_API_KEY JIRA_EMAIL JIRA_API_TOKEN
  export FACTORY_TICKET="${1:-}"
  CLAUDE_PROJECT_ARGS=()
  if [[ ! -f project.yaml ]]; then
    return 0
  fi
  if [[ -n "$FACTORY_TICKET" ]]; then
    node scripts/factory/project.ts check-ticket "$FACTORY_TICKET" || exit 2
  fi
  local ws="${FACTORY_WORKSPACE:-$PWD/workspace}"
  mkdir -p "$ws"
  export FACTORY_GRAPH="$ws/.graph/graph.json"
  local mcp
  mcp="$(node scripts/factory/graph.ts mcp-file)" || exit 2
  if [[ -n "$mcp" ]]; then
    CLAUDE_PROJECT_ARGS=(--mcp-config "$mcp" --strict-mcp-config)
  fi
}

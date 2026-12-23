#!/usr/bin/env bash
# Shared by claude.sh and scan.sh. Source, don't execute.
#
#   factory_env <ticket-or-empty> [--require-project]
#
# One factory serves one project (docs/adr/0010). Sets:
#   FACTORY_TICKET        exported; the ticket given, if any
#   FACTORY_GRAPH         exported; the code graph the graph MCP server reads (make graph)
#   CLAUDE_PROJECT_ARGS   the factory's MCP servers (.mcp.json, written by make init), and only those
# With --require-project it stops when the factory has no project yet (make init).

factory_env() {
  # An agent never gets the tracker's keys, even when your shell exports them.
  unset LINEAR_API_KEY JIRA_EMAIL JIRA_API_TOKEN
  export FACTORY_TICKET="${1:-}"
  CLAUDE_PROJECT_ARGS=()
  if [[ ! -f project.yaml ]]; then
    if [[ "${2:-}" == "--require-project" ]]; then
      echo "this factory has no project yet. Run: make init" >&2
      exit 2
    fi
    return 0
  fi
  if [[ -n "$FACTORY_TICKET" ]]; then
    node scripts/factory/project.ts check-ticket "$FACTORY_TICKET" || exit 2
  fi
  local ws="${FACTORY_WORKSPACE:-$PWD/workspace}"
  mkdir -p "$ws"
  export FACTORY_GRAPH="$ws/.graph/graph.json"
  if [[ -f .mcp.json ]]; then
    CLAUDE_PROJECT_ARGS=(--mcp-config .mcp.json --strict-mcp-config)
  fi
}

# 0004. Trackers through their hosted MCP servers, with a recorded tool contract

- Status: Superseded by 0013
- Date: 2026-12-21
- Deciders: project owner

## Context
Agents must read and update tickets on Linear or Jira. Options are the vendors' hosted MCP servers or our own API clients. Vendors rename tools (Atlassian's v2 server renamed several Jira tools), and a wrong name would fail in the middle of a ticket.

## Decision
Agents use the tracker's hosted MCP server: Linear (`https://mcp.linear.app/mcp`) or Atlassian v2 with all tools listed (`https://mcp.atlassian.com/v2/mcp?tools=all`), signed in once per project with `/mcp` (OAuth); no tracker key is stored. The tools the factory uses are pinned in `scripts/factory/tracker/tools.json`, recorded from published sources with commit and date. `make check` fails if any agent, `/pick` or `settings.json` names a tool outside that list or an old name; `/pick` checks the tools are present before touching a ticket.

## Alternatives considered
- **Our own REST/GraphQL clients with API keys.** For: full control, stable contracts. Against: keys to store and rotate, two clients to build and maintain in Phase 1, and agents would need wrapper tools anyway. Planned only for the Phase 2 dispatcher and the UI (read-only adapter).
- **Atlassian v2 with on-demand tool discovery.** For: smaller context. Against: agents' fixed tool lists and the permission allowlist need stable names up front.

## Consequences
- Every action in the tracker shows as the developer.
- Tool renames are caught by `make check` once `tools.json` is updated, and at the latest by `/pick`'s preflight.
- Three Jira tools (`editJiraIssue`, `getTransitionsForJiraIssue`, `transitionJiraIssue`) are unconfirmed for v2 until the first real run.

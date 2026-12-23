# 0006. One code graph per project with graphify, over MCP

- Status: Accepted; freshness, links between repos and how agents use it changed by 0015
- Date: 2026-12-21
- Deciders: project owner

## Context
Tickets span repos, and reading whole repos into context is slow and expensive. Agents need to find the few relevant files and the links between repos.

## Decision
`make graph` builds one graph per project across all its repos with graphify (`graphifyy[mcp]`, pinned; offline tree-sitter parsing, no LLM calls), merged into `<workspace>/.graph/graph.json` and served to agents through the project's `graph` MCP server. Agents query the graph first and open only the files it points to; `/pick` rebuilds it when older than 24 hours. Without it, agents fall back to search.

## Alternatives considered
- **A graph database (Neo4j, Memgraph, NebulaGraph).** For: rich queries, scale. Against: a service to run (0002), heavy for one laptop.
- **Embeddings / vector search.** For: fuzzy recall. Against: needs an embedding service or model, opaque results, no structural links.
- **No index (search only).** For: nothing to maintain. Against: more tokens and missed cross-repo links on large projects.

## Consequences
- A Python tool (installed with pipx) is a dependency of the laptop and the devcontainer.
- Links that go over HTTP or GraphQL between repos are not seen by a code scan; contract edges are planned for Phase 2.
- The token saving must be measured on a real project (Phase 3 metrics) before relying on it further.

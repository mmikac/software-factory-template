# 0015. A fresh graph with links between repos, and one context pack per run

- Status: Accepted (extends 0006)
- Date: 2026-12-23
- Deciders: project owner

## Context
Measured on this repo, a precise graph query ("what depends on `readProject`") answers in 2.4 KB what takes 114 KB of files to read. But broad queries returned about 11,300 tokens against a requested 2,000; the graph was up to 24 hours old and never contained the ticket's own changes; and a web app calling an API over HTTP or GraphQL had no link to it, which is what a graph across repos is for.

## Decision
- **Fresh:** before planning, the clones are fetched and only the repos whose commit changed are indexed again. Before a review, the ticket gets its own graph: its worktrees, plus the clones of the other repos.
- **Links between repos** (`contracts.ts`): the source is scanned for both sides of a call: NestJS controllers and resolvers, routers, GraphQL schemas and Hasura tables on one side; `fetch`, HTTP clients and GraphQL documents on the other. Matches become edges marked `INFERRED`: leads to check, not facts.
- **Context pack** (`context.ts`): code ranks the project's files against the ticket or the plan and gives the agent the best ones with their symbols, lines, and what uses them, in at most 16,000 characters (about 4,000 tokens). The reviewer gets what depends on the changed files instead.
- **Precise queries only:** agents keep `affected`, `get_node`, `get_neighbors` and `shortest_path`; the broad `query_graph` is no longer offered, and tool answers are capped.

## Alternatives considered
- **A graph database** (Neo4j, Memgraph). Fixes none of the gaps above and is a service to run (0002, 0006).
- **OpenAPI and generated clients as the source of the links.** More exact, but only for repos that have them. Can be added as another reader.
- **Embeddings for the ranking.** Finds synonyms that words miss. Against: a model or service, and results nobody can explain. Reconsider if packs miss files on real tickets.

## Consequences
- The ranking matches words, so a ticket that names nothing the code names gets a weak pack; the agent then searches as before. The pack is a start, not a limit.
- The link scan reads text, not types: routes built from variables are missed.
- Savings must be measured on real tickets: the UI shows tokens per step.

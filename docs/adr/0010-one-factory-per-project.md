# 0010. One factory per project

- Status: Accepted
- Date: 2026-12-22
- Deciders: project owner
- Supersedes: [0005](0005-one-project-per-session.md); refines [0001](0001-hub-links-projects.md)

## Context
0001 made the factory a hub that projects are linked to, and 0005 let one hub hold several projects, kept apart per Claude Code session: `P=` on every command, ticket-key routing, a project picker in the UI, and guard rules that block another project's paths. That works, but every command, script and screen carries a project argument, and the separation rests on a guard rule (a guard rail, not a boundary: 0008). The owner wants something simpler: clone the template, connect one project, done.

## Decision
A factory serves exactly one project. The template is cloned (or made with GitHub's "Use this template") once per project; `make init` asks everything once and writes the project's files at the factory's root:

- `project.yaml`: tracker and board, every linked repo, compliance, storage, and `settings:` (scope, budgets, branch prefixes, UI port) layered over the template's defaults in `factory.config.yaml`;
- `.mcp.json`: the tracker's MCP server (and the graph's);
- `profiles/<repo>.yaml`: each repo's approved profile (`make scan`);
- `workspace/` (gitignored): the read-only clones, ticket worktrees and the graph.

`make add-repo` links another repo later. No command takes a project argument; the UI shows the one project.

## Alternatives considered
- **Keep several projects per hub (0005).** For: one copy of the factory to update. Against: a project argument everywhere, isolation by guard rule, more code and more ways to pick the wrong project.
- **Install the factory into each project repo.** For: no separate repo. Against: rejected in 0001 (product repos stay clean; one setup spans all of a project's repos).

## Consequences
- Isolation between projects is by construction: separate folders, separate sessions, separate Claude Code memory (memory is per folder). The guard no longer needs cross-project rules.
- Several projects mean several factories; template improvements reach them through `make factory-update` (0012), so the template's files and the project's files must stay separate (they do: the template ships no `project.yaml`, `.mcp.json` or `profiles/`).
- 0006 still holds: one graph across the project's repos, now in `workspace/.graph/`.
- The Phase 2 dispatcher runs per factory; watching several factories is a later question.

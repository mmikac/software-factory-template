# Architecture decision records

One file per decision that shapes the factory: what was decided, why, what else was considered, and what it costs. Write one before building anything that is hard to undo; change a decision with a new record that supersedes the old one, never by editing history.

| # | Decision | Status |
|---|---|---|
| [0001](0001-hub-links-projects.md) | The factory is a hub that projects are linked to, not installed into | Accepted |
| [0002](0002-no-services-in-the-factory.md) | The factory runs no services; the stack is knowledge (skills) | Accepted |
| [0003](0003-plain-typescript-on-node.md) | Hub code is plain TypeScript run by Node, no framework | Accepted |
| [0004](0004-tracker-through-hosted-mcp.md) | Trackers through their hosted MCP servers, with a recorded tool contract | Accepted |
| [0005](0005-one-project-per-session.md) | One project per Claude Code session | Superseded by 0010 |
| [0006](0006-code-graph-with-graphify.md) | One code graph per project with graphify, over MCP | Accepted |
| [0007](0007-vendored-pinned-skills.md) | Official skills vendored, pinned and hashed; local guidance in an overlay | Accepted |
| [0008](0008-security-layers.md) | The guard hook is a guard rail; the sandbox and branch protection are the boundaries | Accepted |
| [0009](0009-dispatcher-runtime.md) | Runtime for the Phase 2 dispatcher | **Proposed: decision needed** |
| [0010](0010-one-factory-per-project.md) | One factory per project: clone the template, connect one board and its repos | Accepted |
| [0011](0011-clarification-chat-in-the-ui.md) | Open questions are answered in a chat in the Factory UI; one summary goes on the ticket | Accepted |
| [0012](0012-template-updates.md) | Factories take template updates with `make factory-update`, as a reviewed PR | Accepted |

## Template

```markdown
# NNNN. Title in the imperative

- Status: Proposed | Accepted | Superseded by NNNN
- Date: YYYY-MM-DD
- Deciders: who

## Context
The forces at play: requirements, constraints, what hurts today.

## Decision
What we do, stated plainly.

## Alternatives considered
Each option with what speaks for and against it.

## Consequences
What becomes easier, what becomes harder, what we must now watch.
```

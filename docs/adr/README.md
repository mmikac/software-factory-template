# Architecture decision records

One file per decision that shapes the factory: what was decided, why, what else was considered, and what it costs. Write one before building anything that is hard to undo; change a decision with a new record that supersedes the old one, never by editing history.

| # | Decision | Status |
|---|---|---|
| [0001](0001-hub-links-projects.md) | The factory is a hub that projects are linked to, not installed into | Accepted |
| [0002](0002-no-services-in-the-factory.md) | The factory runs no services; the stack is knowledge (skills) | Accepted |
| [0003](0003-plain-typescript-on-node.md) | Hub code is plain TypeScript run by Node, no framework | Accepted |
| [0004](0004-tracker-through-hosted-mcp.md) | Trackers through their hosted MCP servers, with a recorded tool contract | Superseded by 0013 |
| [0005](0005-one-project-per-session.md) | One project per Claude Code session | Superseded by 0010 |
| [0006](0006-code-graph-with-graphify.md) | One code graph per project with graphify, over MCP | Accepted |
| [0007](0007-vendored-pinned-skills.md) | Official skills vendored, pinned and hashed; local guidance in an overlay | Accepted |
| [0008](0008-security-layers.md) | The guard hook is a guard rail; the sandbox and branch protection are the boundaries | Accepted |
| [0009](0009-dispatcher-runtime.md) | Plain TypeScript for picking up tickets automatically, no separate service | Accepted |
| [0010](0010-one-factory-per-project.md) | One factory per project: clone the template, connect one board and its repos | Accepted |
| [0011](0011-clarification-chat-in-the-ui.md) | Open questions are answered in a chat in the Factory UI; one summary goes on the ticket | Accepted |
| [0012](0012-template-updates.md) | Factories take template updates with `make factory-update`, as a reviewed PR | Accepted |
| [0013](0013-code-runs-the-workflow.md) | Code runs the workflow and talks to the tracker's API; models only judge | Accepted |
| [0014](0014-sqlite-state-store.md) | The factory's state lives in one SQLite file | Accepted |
| [0015](0015-fresh-graph-and-context-packs.md) | A fresh graph with links between repos, and one context pack per run | Accepted |
| [0016](0016-settings-in-the-factory-ui.md) | Ask only for connections in `make init`; change settings in the Factory UI | Accepted |
| [0017](0017-scan-and-graph-are-optional.md) | `make scan` and `make graph` are optional, and off for now | Accepted |
| [0018](0018-start-tickets-from-the-factory-ui.md) | Start and stop a ticket from the Factory UI; the list shows how tickets relate | Accepted |
| [0019](0019-autopilot-in-the-factory-ui.md) | Autopilot: a switch in the Factory UI that plans and builds by itself | Accepted |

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

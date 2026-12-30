# 0017. `make scan` and `make graph` are optional, and off for now

- Status: Accepted (changes 0006 and 0015 for now)
- Date: 2026-12-30
- Deciders: project owner

## Context
On the first real project neither command worked well enough, and both stood between a set-up factory and its first ticket. Only one was really needed: without an approved profile, which `make scan` proposes, `make pick` refused to write code. The graph only saves tokens.

## Decision
- `scan.enabled` and `graph.enabled` in `factory.config.yaml`, both `false`. A factory turns one on under `settings:` in `project.yaml`. The code stays, with its tests.
- **Graph off:** nothing is built or read, agents don't get its MCP server, and they find code with search. `make pick` still brings the clones up to date before planning.
- **Scan off:** a profile is optional. An approved one, written by hand, works as before. Without one the factory runs none of that repo's commands, and its CI on the PR is the check. Commands from an unapproved profile never run, and are not shown to agents as usable.
- What was not checked is said: to the reviewer, in the PR, and on the ticket for each repo. A repo with neither check commands nor CI is marked, because nothing ran its tests.

## Alternatives considered
- **Remove both.** For: less code. Against: this is meant for now; the profile format and the graph stay useful.
- **Guess the check commands from `package.json`.** For: local checks without a file. Against: runs commands on the user's machine that nobody approved.
- **Keep requiring a profile, written by hand.** For: every change is checked before its PR. Against: another step before the first ticket. It is recommended in SETUP.md instead.

## Consequences
- The first ticket needs only `make init` and a board.
- Without a profile, mistakes show up later, in CI, and the coder can't run the tests it writes. Each round through CI is slower than a local check.
- Without the graph, planning and coding cost more tokens in large repos.

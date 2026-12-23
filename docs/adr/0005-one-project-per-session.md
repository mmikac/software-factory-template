# 0005. One project per Claude Code session

- Status: Superseded by [0010](0010-one-factory-per-project.md)
- Date: 2026-12-21
- Deciders: project owner

## Context
A developer may link several projects (different clients, boards, compliance needs). Their code, tickets and context must not mix: a session working on one project must not read or change another's.

## Decision
Each Claude Code session is for one project: `make claude P=<p>` (or `make pick`) starts it with only that project's MCP servers (`--strict-mcp-config`), its workspace and `FACTORY_PROJECT` set; the guard blocks paths of other projects. `P` is optional with one project, and a ticket key finds its project.

## Alternatives considered
- **A separate hub per project.** For: total isolation. Against: N copies of the factory to update; defeats a shared, reviewed setup.
- **One session for all projects.** For: convenience. Against: mixed context, the wrong board or repo one typo away.

## Consequences
- Isolation is per session, not per OS user: Claude Code's memory is per folder, and every session starts in the hub, so project facts belong in the project's files and tracker, not in memory.
- The Phase 2 dispatcher must start one session per ticket in that ticket's project.

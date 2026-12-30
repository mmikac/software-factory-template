# 0003. Hub code is plain TypeScript run by Node, no framework

- Status: Accepted
- Date: 2026-12-21
- Deciders: project owner (decided after the fact in review; see 0009 for the next decision)

## Context
The hub's code is glue around Claude Code: hooks that run before every tool call and must start in milliseconds, short command-line tools (`init`, `add-project`, worktrees, budgets, security scan, graph), and a small read-only local UI. None of it runs as a long-lived service in Phase 1. It holds GitHub and tracker access, so its dependency surface matters.

## Decision
Plain TypeScript, strict, run directly by Node 24.9+ (type stripping: erasable syntax only, `.ts` imports), with `node:test` for tests. One runtime dependency (`yaml`). The UI server uses only `node:http`; the UI client is compiled by `tsc` (no bundler, no framework).

## Alternatives considered
- **NestJS.** For: the team's stack, structure, DI, testing tools. Against: built for long-running HTTP services; its bootstrap and dependency tree cost startup time and supply-chain surface in tools that run for milliseconds and exit. A strong candidate for the Phase 2 dispatcher (0009).
- **Rust (or Go).** For: single static binary, speed, safety. Against: a compile toolchain on every laptop, slower iteration, and the work is I/O glue around `git`, `gh` and `claude`, where speed doesn't matter; harder for the team and the factory's own agents to maintain.
- **Bash.** For: zero dependencies. Against: untestable at this size, fragile quoting, no types. Kept only for thin wrappers.

## Consequences
- No build step for scripts and hooks; Node 24.9+ is required (checked by `make check`).
- Only erasable TypeScript syntax in scripts (no enums, namespaces, parameter properties).
- When a long-running service appears (the dispatcher), this decision does not automatically extend to it: see 0009.

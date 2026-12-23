# 0009. Runtime for the Phase 2 dispatcher

- Status: **Proposed: decision needed from the project owner before Phase 2 starts**
- Date: 2026-12-21
- Deciders: project owner

## Context
Phase 2 adds a long-running process: the dispatcher polls the tracker for eligible tickets, starts one headless Claude Code session per ticket in its project (0005), tracks runs, enforces concurrency and budgets, and feeds live updates to the Factory UI through tracker and GitHub adapters. Unlike the Phase 1 scripts (0003), it is a service: it needs scheduling, retries, structured logs, health, graceful shutdown and tests around external APIs.

Since this was proposed, 0013 and 0014 built most of what it needs: the workflow is a program with checkpoints and locks, the tracker and GitHub adapters exist, and state is in SQLite. What is left is a loop that runs `make pick` for up to N tickets, with logs, shutdown and start at login.

## Options
- **NestJS** (the team's stack). For: structure for a service (modules, DI, config validation, scheduling, health checks), first-party testing tools, the team and the factory's agents already know it. Against: heavier dependency tree and startup; must stay separate from hooks and CLI tools, which remain plain scripts.
- **Plain TypeScript on Node** (extend 0003). For: no new dependencies, one style across the hub. Against: we would hand-build what a framework gives (config validation, lifecycle, DI for testable adapters); risk of an ad-hoc service.
- **Rust or Go.** For: single binary, low resource use. Against: a second language in the hub, slower iteration, separate test tooling; no need for the performance.

## Recommendation
Revised on 2026-12-23: with so little left to build, extending plain TypeScript (0003) now looks like the smaller design; NestJS pays off once there are more services than one loop. To be decided by the owner before Phase 2.

The original recommendation: NestJS for the dispatcher and the UI's backend adapters, in its own package under `tools/`; hooks and CLI tools stay plain TypeScript (0003).

## Consequences (if accepted)
- A second package with its own dependencies, lockfile entries and CI job.
- The UI server moves behind the NestJS app or stays a thin read-only proxy; decided with the Phase 2 design.

# 0019. Autopilot: a switch in the Factory UI

- Status: Accepted (settles 0009, extends 0018)
- Date: 2026-12-30
- Deciders: project owner

## Context
Phase 2 is about the factory picking up tickets by itself. The design had a dispatcher for that: a background service that starts at login. Since 0013, 0014 and 0018, everything it needed exists except the loop: the workflow with its gates, locks and budgets, the copy of the board, and a way to start, watch and stop a run.

Running without anyone pressing a button brings its own risks: tokens spent unseen, the same ticket started over and over, and a full Todo column turned into a pile of plans nobody has read.

## Decision
- **A switch on the page**, in plain TypeScript inside the UI server. It works while `make ui` runs and is always off when it starts.
- **It plans new tickets and builds approved plans**, one ticket at a time, through the same run as the buttons. A build that was cut short is finished first; then the order is that of `make pick` (`scripts/factory/queue.ts` serves both). Approving plans and merging stay with people.
- **It decides right after each copy of the board**, never on older data, and the run reads the ticket again.
- **Limits:**
  - It plans no further ticket while `autopilot.max_waiting` (3) tickets wait for an answer or an approval. Approved plans are still built.
  - A ticket is taken again only once its status changed since its last run, so nothing goes round in circles.
  - *Stop* on a run turns autopilot off, and that ticket is left alone. Two failed runs in a row turn it off too: then the cause is not the ticket.
  - The budgets and the circuit breaker per ticket apply as always.

## Alternatives considered
- **A background service (launchd, systemd).** Works without the page open. Against: tokens spent with nothing on screen, two service managers to support, logs and commands of its own.
- **NestJS for it** (the open question of 0009). Structure for a service. Against: a second application with its own dependencies for one loop.
- **Webhooks from the tracker.** Instant. Against: they need a public address; a laptop has none.
- **Only plan, or only build.** Safer by doing less. Against: approving the plan already stands between the two.

## Consequences
- Anyone who can assign you a ticket can have it planned while autopilot is on. Planning is read-only: the advisor can't edit, run commands or reach the network, and its plan is yours to approve. Code is written only from an approved plan (SECURITY.md).
- It stops when the laptop sleeps or `make ui` ends; finished steps are kept.
- Working on requested changes in a PR is still a button (*Check the PRs*).
- Several tickets at once stay in Phase 3.
- `make factory-start` / `factory-stop` and the `dispatcher:` settings, which never did anything, are gone.

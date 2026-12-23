# Dispatcher: TODO(Phase 2)

Not built yet. Its runtime is an open decision: docs/adr/0009.

A loop that, every `dispatcher.poll_seconds`, takes the next eligible tickets (up
to `dispatcher.max_concurrency`) through their next step. The step itself exists:
`scripts/factory/workflow.ts` picks the ticket, holds the locks, keeps the budget
and continues from its checkpoints. What is missing is the loop, its logs and
shutdown, running inside the devcontainer, and starting at login (launchd on
macOS, a systemd user unit on Linux) with `make factory-start`.

Until then: run `make pick` by hand.

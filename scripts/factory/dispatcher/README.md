# Dispatcher: TODO(Phase 2)

Not built yet. See docs/factory/SPEC.md section 9 and docs/factory/TODO.md.

A small Node/TypeScript process that polls the tracker API (no LLM) every
`dispatcher.poll_seconds`, finds actionable tickets, and for each (up to
`dispatcher.max_concurrency`): sets the lock label, runs `make wt T=<ID>`, runs
`scripts/factory/pick.sh <ID>` inside the devcontainer, records the run in
`.factory/runs/`, and removes the lock. Started at login by a launchd plist
(macOS) / systemd user unit (Linux) via `make factory-start`.

Until then: run `/pick` or `make pick T=<ID>` by hand.

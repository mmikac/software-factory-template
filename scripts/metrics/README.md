# Metrics: TODO(Phase 3)

Not built yet. See docs/factory/SPEC.md section 16.

Already recorded in Phase 1: every agent run, in the `runs` table of
`.factory/factory.db` (ticket, step, tokens per model, turns, cost, duration).
The Factory UI shows them per step.

Phase 3 adds `make factory-report` (weekly summary) and the "merged without
rework" field.

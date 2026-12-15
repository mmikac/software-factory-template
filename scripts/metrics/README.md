# Metrics: TODO(Phase 3)

Not built yet. See docs/factory/SPEC.md section 14.

Already there in Phase 1: `scripts/factory/budget.mjs record|record-json` appends
one JSON line per recorded run to `.factory/metrics.jsonl` (ticket, step,
tokens, turns, result, cost, fix rounds).

Phase 3 adds `make factory-report` (weekly summary) and the "merged without
rework" field.

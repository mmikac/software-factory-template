# Factory dashboard: TODO(Phase 2 minimal, Phase 3 full)

Not built yet. Design: docs/factory/SPEC.md section 14.1.

A read-only single-page app (React + a thin local server), started with
`make dashboard`, bound to localhost. Factory tooling, so it lives here and not
in the product's `apps/`. It never shows `.env` or keys.

Views: work by state, live runs, tokens in/out and cost, model utilisation,
agent utilisation, budgets and circuit breakers, quality.

Data it will read, already collected since Phase 1:

| File (main checkout) | Written by | Contents |
|---|---|---|
| `.factory/metrics.jsonl` | `scripts/factory/budget.ts record-json` (via `make pick`) | one line per run: ticket, step, tokens, turns, result, cost, per-model usage |
| `.factory/agents.jsonl` | `.claude/hooks/agent-log.ts` (SubagentStart/Stop) | one line per subagent start/stop: agent, ticket, session, transcript path |
| `.factory/budget/<ID>.json` | `scripts/factory/budget.ts` | fix rounds, tokens, breaker state per ticket |
| `.factory/runs/*.json` | `scripts/factory/pick.sh` | raw `claude -p` results |
| tracker | adapter (`scripts/factory/tracker/`, Phase 2) | tickets by status, locks, blocked |

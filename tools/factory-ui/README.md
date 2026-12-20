# Factory UI: TODO(Phase 1, being built)

Not built yet. Design: `docs/factory/SPEC.md` section 14.

A read-only single-page app (React + a thin local server), started with
`make ui`, bound to localhost, with a project picker. It never shows `.env`
or keys, and it can't approve, merge or deploy: every action links out to the
tracker or GitHub.

Main page: the **Factory floor**: five stages (Intake, Planning, Build,
Quality, Ship), your two booths (You approve, You merge) and Shipped. Click a
stage for its tickets; click a ticket for its details. Also: needs attention
(waiting for you, failed, stale) and usage (tokens, models, agents, budgets).

Data it will read, already collected:

| File (hub checkout) | Written by | Contents |
|---|---|---|
| `.factory/metrics.jsonl` | `scripts/factory/budget.ts record-json` (via the headless pick) | one line per run: ticket, step, tokens, turns, result, cost, per-model usage |
| `.factory/agents.jsonl` | `.claude/hooks/agent-log.ts` (SubagentStart/Stop) | one line per subagent start/stop: agent, ticket, session, transcript path |
| `.factory/budget/<ID>.json` | `scripts/factory/budget.ts` | fix rounds, tokens, breaker state per ticket |
| `.factory/runs/*.json` | `scripts/factory/pick.sh` | raw `claude -p` results |
| tracker | its MCP server via the factory's run log; optionally its API key for a full board view | tickets by status, locks, blocked |

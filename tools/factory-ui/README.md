# Factory UI

```bash
make ui     # http://localhost:4310 (ui.port in factory.config.yaml)
```

A read-only page on your laptop showing what the factory is doing, per project (picker at the top). It never shows `.env` or keys, and it can't approve, merge or deploy: every action links out to the tracker or GitHub.

- **Factory floor:** five stages (Intake, Planning, Build, Quality, Ship), your two booths (You approve, You merge) and Shipped. Lit windows and smoke mean an agent is working there; a red window means a ticket there failed or is blocked. Click a stage for its tickets, a ticket for its details: steps, repos and PRs, budget, timeline, compliance evidence.
- **Needs attention:** waiting for you (questions, plan approval, PR review), failed or blocked, and stale (no activity for 48 h).
- **Usage & projects:** runs, tokens in and out, cache reads, cost, how often checks passed first time; tokens per day; usage by model and by agent; the project's repos; each ticket's budget.

It refreshes every 10 seconds.

## Where the data comes from
All files are in the hub checkout and gitignored. The UI only reads them.

| File | Written by | Used for |
|---|---|---|
| `.factory/events.jsonl` | `/pick`, via `scripts/factory/events.ts` | each ticket's step: the floor, timelines, links, PRs |
| `.factory/metrics.jsonl` | `make pick` (`budget.ts record-json`) | tokens, cost and model usage per run |
| `.factory/agents.jsonl` | the `agent-log` hook (SubagentStart/Stop) | agent runs and minutes |
| `.factory/budget/<ID>.json` | `scripts/factory/budget.ts` | fix rounds, tokens, circuit breaker |
| `.factory/evidence/<ID>/` | `make security`, `/pick` | security and compliance evidence |
| `<workspace>/<project>/.worktrees/` | `make wt` | repos and branch per ticket |

Usage is recorded for headless runs (`make pick`); an interactive `/pick` records events and agent runs but not tokens.

## Code
- `server/server.ts`: `node:http`, binds 127.0.0.1, accepts only `localhost`/`127.0.0.1` Host headers, GET and HEAD only, strict Content-Security-Policy.
- `server/data.ts`: builds the page's state from the files above (tested in `server/data.test.ts`).
- `client/index.html`, `client/app.ts`: the page. `app.ts` is TypeScript compiled by `tsc` (`make ui-build`, which `make ui` runs first) into `.factory/ui/app.js`; no bundler, no runtime dependencies. Ticket text is untrusted: it is only ever set as text, and links are made only for http(s) URLs.

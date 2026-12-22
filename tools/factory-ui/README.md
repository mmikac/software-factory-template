# Factory UI

```bash
make ui     # http://localhost:4310 (ui.port, or settings.ui.port in project.yaml)
```

One page on your laptop showing what this factory is doing. It never shows `.env` or keys, and it can't approve plans, merge or deploy: those links go out to the tracker or GitHub. Its only writes are the questions chat (docs/adr/0011).

- **Needs you:** tickets with open questions (answer them in the chat), plans to approve in the tracker, PRs to merge on GitHub, and failed or blocked tickets.
- **Questions chat:** opens beside the page. The advisor's questions are at the top; ask it anything about them ("what does the code do today?") and answer. *Resolve…* has the advisor draft a summary (answers, decisions, assumptions, follow-ups); you edit it and post it, as one comment, on the ticket. `/pick <ID>` then writes the plan from it. The chat itself stays in the factory (`.factory/chat/<ID>.json`).
- **Factory floor:** five stages (Intake, Planning, Build, Quality, Ship), your two booths (You approve, You merge) and Shipped. Lit windows and smoke mean an agent is working there; a red window means a ticket there failed or is blocked. Click a stage for its tickets, a ticket for its details: steps, repos and PRs, budget, timeline, compliance evidence.
- **Usage line** in the header: runs, tokens in and out, cost, how often checks passed first time.

It refreshes every 10 seconds.

## Where the data comes from
All files are in the factory and gitignored.

| File | Written by | Used for |
|---|---|---|
| `.factory/events.jsonl` | `/pick`, via `scripts/factory/events.ts` | each ticket's step: the floor, timelines, links, PRs |
| `.factory/chat/<ID>.json` | `/pick` (opens), the UI (messages, summary) | the questions chat |
| `.factory/metrics.jsonl` | `make pick` and chat runs (`budget.ts record-json`) | tokens, cost and model usage per run |
| `.factory/agents.jsonl` | the `agent-log` hook (SubagentStart/Stop) | agent runs and minutes |
| `.factory/budget/<ID>.json` | `scripts/factory/budget.ts` | fix rounds, tokens, circuit breaker |
| `.factory/evidence/<ID>/` | `make security`, `/pick` | security and compliance evidence |
| `workspace/.worktrees/` | `make wt` | repos and branch per ticket |

## How the chat runs
Each message runs the advisor headless through Claude Code (`claude -p --agent advisor`, one session per ticket, resumed), with this factory's `.mcp.json`, hooks and Claude login. Limits:
- the chat run denies every tracker write tool, Edit, Write and Bash;
- posting the summary is a separate run with no built-in tools and only the tracker's comment tool, followed by a read-only run that checks the comment landed (a marker in it keeps a retry from posting twice);
- every run is checked against the ticket's budget first and recorded in it after; one run per ticket at a time.

## Code
- `server/server.ts`: `node:http`, binds 127.0.0.1, accepts only `localhost`/`127.0.0.1` Host headers, strict Content-Security-Policy. POST only on the chat routes, and only with this server's Origin, the page's request token in `x-factory-token` (random per start), a JSON body under 32 KB.
- `server/chat.ts`: the chat service (tested with a fake Claude in `server/chat.test.ts`); `scripts/factory/chat.ts`: threads, prompts, the ticket note.
- `server/data.ts`: builds the page's state from the files above (`server/data.test.ts`).
- `client/index.html`, `client/app.ts`: the page. `app.ts` is TypeScript compiled by `tsc` (`make ui-build`, which `make ui` runs first) into `.factory/ui/app.js`; no bundler, no runtime dependencies. Ticket text and the advisor's replies are untrusted: they are only ever set as text, and links are made only for http(s) URLs.

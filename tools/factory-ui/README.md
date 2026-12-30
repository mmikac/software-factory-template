# Factory UI

```bash
make ui     # http://localhost:4310 (ui.port, or settings.ui.port in project.yaml)
```

One page on your laptop showing what this factory is doing. It never shows `.env` or keys, and it can't approve plans, merge or deploy: those links go out to the tracker or GitHub. Its only writes are the questions chat (docs/adr/0011), starting and stopping a ticket's run (docs/adr/0018), by hand or by autopilot (docs/adr/0019), and the settings (docs/adr/0016).

- **Needs you:** tickets with open questions (answer them in the chat), plans to approve in the tracker, PRs to merge on GitHub, and failed or blocked tickets.
- **Your tickets:** your open tickets as a tree: sub-tickets under their parent (also a parent that is not yours), blockers before what they block. The button takes a ticket through its next step; the ticket's details say what that is, or what you do first. The current run is at the top of the page: its step, what the agent is doing, and *Stop*. One run at a time; it ends when `make ui` ends, and starting it again continues.
- **Autopilot** (switch at the top right): starts those next steps by itself: it plans new tickets and builds approved plans, one at a time. A line at the top says what it is doing or waiting for. It plans no more while `autopilot.max_waiting` tickets wait for you, takes a ticket again only after its status changed, and turns off on *Stop* or after two failures in a row. Always off when `make ui` starts.
- **Questions chat:** opens beside the page. The advisor's questions are at the top; ask it anything about them ("what does the code do today?") and answer. *Resolve…* has the advisor draft a summary (answers, decisions, assumptions, follow-ups); you edit it and post it, as one comment, on the ticket. *Write the plan* then has the advisor plan from it. The chat itself stays in the factory.
- **Factory floor:** five stages (Intake, Planning, Build, Quality, Ship), your two booths (You approve, You merge) and Shipped. Lit windows and smoke mean an agent is working there; a red window means a ticket there failed or is blocked. Click a stage for its tickets, a ticket for its details: steps, repos and PRs, budget, timeline, compliance evidence.
- **Settings** (button at the top right): compliance standards, storage provider, active sprint only, branch prefixes, budgets, the UI's port. They are saved in `project.yaml`, where only values that differ from the template's default are kept under `settings:`; commit the file to share them. The list, limits and defaults are in `scripts/factory/settings.ts`.
- **Usage:** a line in the header (runs, tokens in and out, cost, how often checks passed first time) and a table of tokens per step.

It refreshes every 10 seconds (the current run every second), and copies the state of the board and the PRs every `ui.sync_seconds` (60) and right after a run. If that fails, the page says so and shows the last known state.

## Where the data comes from
Everything is in the factory and gitignored: `.factory/factory.db` (SQLite, docs/adr/0014), `.factory/evidence/<ID>/` and `workspace/.worktrees/`.

| Table | Written by | Used for |
|---|---|---|
| `tickets`, `prs` | `scripts/factory/sync.ts` (the tracker and GitHub, no model) and `make pick` | live status, relations and CI |
| `events` | `make pick` | each ticket's steps and timeline |
| `chats` | `make pick` (opens), the UI | the questions chat |
| `runs`, `budgets` | every agent run | tokens, cost, fix rounds, circuit breaker |

A ticket's place on the floor comes from the board; the events add what the factory is doing to it right now.

## How the chat runs
Each message is one advisor run through Claude Code (`claude -p --agent advisor`), one session per ticket, resumed. The first message carries the ticket and its code context.
- The advisor has no edit tools and no access to the tracker.
- Posting the summary is one API call by the server. It first looks for the summary's marker on the ticket, so a retry never posts twice.
- Every run is checked against the ticket's budget first and recorded in it after; one run per ticket at a time.

## Code
- `server/server.ts`: `node:http`, binds 127.0.0.1, accepts only `localhost`/`127.0.0.1` Host headers, strict Content-Security-Policy. POST only on the chat, run, autopilot and settings routes, and only with this server's Origin, the page's request token in `x-factory-token` (random per start), a JSON body under 32 KB.
- `server/chat.ts`: the chat service (tested with a fake advisor and tracker in `server/chat.test.ts`); `scripts/factory/chat.ts`: threads, prompts, the ticket note.
- `server/runs.ts`: starts, watches and stops `scripts/factory/workflow.ts <ID> --report` in its own process group (`server/runs.test.ts`, with a real child process).
- `server/autopilot.ts`: decides after each copy of the board what to start next (`server/autopilot.test.ts`); the order of tickets is `scripts/factory/queue.ts`, shared with `make pick`.
- `server/tree.ts`: the order and nesting of the ticket list (`server/tree.test.ts`).
- `server/data.ts`: builds the page's state from the data above (`server/data.test.ts`).
- `client/index.html`, `client/app.ts`: the page. `app.ts` is TypeScript compiled by `tsc` (`make ui-build`, which `make ui` runs first) into `.factory/ui/app.js`; no bundler, no runtime dependencies. Ticket text and the advisor's replies are untrusted: they are only ever set as text, and links are made only for http(s) URLs.

# 0011. Open questions are answered in a chat in the Factory UI

- Status: Accepted; since 0013 the workflow opens the chat, posting is one API call without a model, and since 0014 chats live in the SQLite store; since 0018 the UI also starts runs
- Date: 2026-12-22
- Deciders: project owner

## Context
When a ticket is unclear, the advisor asks questions. They used to be posted as a ticket comment, and the back-and-forth happened in comments: slow (a `/pick` run per answer), noisy for teammates watching the ticket, and awkward for follow-ups such as "what does the code do today?". The owner wants that conversation inside the factory, with only the outcome on the ticket.

## Decision
- The advisor returns its questions; it no longer posts them. `/pick` opens a chat (`.factory/chat/<ID>.json`, local, gitignored), posts **one short note** on the ticket (the questions, and that they are being answered in the factory) and sets `Needs input`.
- The Factory UI lists the chat under *Needs you*. Each message runs the advisor headless **through Claude Code itself**: `claude -p --agent advisor`, one session per ticket created with `--session-id` and resumed with `--resume`, through `with-env.sh` with `--mcp-config .mcp.json --strict-mcp-config`.
- *Resolve* asks the advisor for a summary (answers, decisions, assumptions, follow-ups). The human edits and confirms it; only then is it posted as **one comment**. `/pick` then writes the plan from it.
- Limits per run: the chat run denies every tracker write tool, Edit, Write and Bash; posting is a separate run with no built-in tools and only the comment tool; a verify run with only the read tool confirms the comment landed (a marker in it makes retries safe: never posted twice). Every run is checked against the ticket's budget first and recorded after. One run per ticket at a time.
- The UI server gains exactly these writes, guarded by: localhost bind and Host check (no DNS rebinding), same Origin, a per-start request token from the page in a custom header, JSON only, 32 KB limit, strict CSP.

## Alternatives considered
- **Claude Agent SDK in the UI server.** For: streaming, finer control. Against: a new dependency, its own API key, and its own copy of the agents, hooks and permissions, which would drift from what `/pick` uses.
- **A `make discuss T=<ID>` terminal session.** For: no UI writes at all. Against: the owner chose the UI; the terminal remains possible by hand.
- **Keep comments.** Against: the reason for this change.

## Consequences
- The UI is no longer read-only. It still cannot approve plans, merge or deploy: those stay in the tracker and GitHub (the four human gates are unchanged).
- The chat costs tokens like any run and counts against the ticket's budget (step `chat`).
- Teammates see the questions and the final answers on the ticket, not the discussion. A teammate who answers in a comment is still read by `/pick`.
- Read-only runs skip the Stop hook's checks (`FACTORY_READ_ONLY_RUN`, set only by the UI server for the processes it starts).

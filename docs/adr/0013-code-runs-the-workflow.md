# 0013. Code runs the workflow and talks to the tracker's API; models only judge

- Status: Accepted (supersedes 0004)
- Date: 2026-12-23
- Deciders: project owner

## Context
`/pick` was a prompt: one Claude session read the ticket through the tracker's MCP server, moved labels and statuses, made worktrees, ran checks, waited for CI and opened PRs, and called agents in between. Every such step resends the conversation so far, so bookkeeping cost tokens and time, and a step could be forgotten or done differently each time. Tool names were a further risk: Atlassian renamed several.

## Decision
- `scripts/factory/workflow.ts` (`make pick [T=<ID>]`) is a program. It does everything that has one right answer: picking the ticket, locks, labels, statuses, comments, worktrees, repo checks, scans, pushing, PRs, waiting for CI, the fix loop and its limits. Each finished step is a checkpoint, so running it again continues where it stopped.
- Models do what needs judgement, one fresh `claude -p` run each, with their input in the prompt and a JSON schema for the answer: **advisor** (understand the ticket; ask, plan or split), **coder**, **reviewer**, **compliance** (only for sensitive changes). Fix rounds resume the same session, so nothing is read twice. There is no triage model any more: the strongest model reads the whole ticket (description, every comment, parent, sub-tickets, links) next to the code it touches.
- The factory's code talks to the tracker through one adapter (`scripts/factory/tracker/`): Linear's GraphQL API or Jira Cloud's REST API, with an **API key in `.env`**. Agents get no tracker tools and no key: `make claude`, `make scan` and every agent run remove it from their environment.

The answers are not worse without MCP. MCP is a transport: the model reads the same ticket text either way, and now always gets all of it instead of what it thought to ask for.

## Alternatives considered
- **MCP for everything (as before).** For: OAuth sign-in, no key to store. Against: tool definitions and every ticket update pass through a model; agents hold write access to the board while reading text anyone can write.
- **Official CLIs (Atlassian's `acli`).** For: maintained by the vendor. Against: Linear has no official one; another tool to install; output made for people.
- **Vendor SDKs.** For: typed. Against: two large dependencies for about ten calls each.
- **Webhooks.** For: instant. Against: need a public address; a laptop has none. Worth another look if the dispatcher ever runs on a server.

## Consequences
- An API key is required. It acts as you, on everything you can reach in the tracker; Linear keys can be limited to one team. It lives in `.env` (mode 600), which agents can't read.
- We maintain two small API clients, tested against a fake server. A change in a vendor's API shows up in `make doctor` or as a clear error, not as a confused agent.
- An injection in a ticket can no longer make an agent change the board, push, or open a PR.
- `/pick` inside a Claude session is gone; `make pick` replaces it.
- `make scan` works the same way since 2026-12-30 (`scripts/factory/scan.ts`). It was still a prompt: a coordinating session updated clones, retyped each profile the scout had returned, and opened the PR, one repo after the other.

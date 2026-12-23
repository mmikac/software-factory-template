# 0014. The factory's state lives in one SQLite file

- Status: Accepted
- Date: 2026-12-23
- Deciders: project owner

## Context
State was spread over JSON and JSON-lines files: events, metrics, budgets, chats. The budget file was read, changed and written back without a lock, so two processes could lose an update; the UI re-read every log every 10 seconds; and there was no place for a copy of the board, so the UI only knew the last step the factory had recorded.

## Decision
`.factory/factory.db`, through Node's built-in `node:sqlite`, in WAL mode, with a busy timeout and numbered migrations (`scripts/factory/store.ts`). It holds events, budgets, runs (tokens, cost and time per step), chats, checkpoints, locks, and a mirror of the board and PR states.

`scripts/factory/sync.ts` fills the mirror with plain API calls (no model): every `ui.sync_seconds` while `make ui` runs, or `make sync`. The tracker and GitHub stay the source of truth: the mirror is only shown, never used to decide a step. Evidence stays in files, because people and PRs read it.

## Alternatives considered
- **Keep the files.** For: readable with any editor. Against: the lost updates and re-reading above; parallel tickets would make both worse.
- **`better-sqlite3`.** For: mature, stable API. Against: a native dependency to build on every laptop. `node:sqlite` is still marked experimental in Node 24; its use is confined to one module, so switching is small.
- **PostgreSQL.** Against: a service (0002).

## Consequences
- Deleting `.factory/` resets the factory's memory; the tracker and GitHub are unaffected, but unfinished tickets start their step again.
- Agents can't write to the file: the guard blocks it, and budgets are changed only by the factory's scripts.
- Looking inside needs `sqlite3 .factory/factory.db` or the UI.

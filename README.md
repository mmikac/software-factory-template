# software-factory-template

A template that turns Linear tickets (Jira in Phase 3) into reviewed, tested PRs using Claude Code agents, running from your laptop (no cloud CI).

- **Design:** [`docs/factory/SPEC.md`](docs/factory/SPEC.md)
- **Set up a new or existing project:** [`SETUP.md`](SETUP.md) (`make init`)
- **Rules for agents:** [`CLAUDE.md`](CLAUDE.md)
- **Not built yet (Phases 2–4):** [`docs/factory/TODO.md`](docs/factory/TODO.md)

Stack: Nx (pnpm) · NestJS · Postgres · Valkey · Hasura · OpenSearch · Docker Compose · devcontainer sandbox.

```bash
nvm use && corepack enable && make install
make init        # tracker, team key, budgets, graph DB... (or install into an existing repo)
make up          # services for this checkout (per-worktree ports)
make check       # lint, typecheck, unit + integration tests, Hasura checks (nx affected)
make help        # everything else
```

Then `make claude` (loads `LINEAR_API_KEY` from `.env`) and `/pick` (next eligible ticket) or `/pick ENG-123`.

**Status: Phase 1**: one ticket end to end, `/pick` run by hand; agents: triage, advisor, coder, reviewer.

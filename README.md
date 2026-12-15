# software-factory-template

A template repo that turns Linear tickets into reviewed, tested PRs using Claude Code agents, running from your laptop (no cloud CI).

- **Design:** [`docs/factory/SPEC.md`](docs/factory/SPEC.md)
- **Set up a new project:** [`SETUP.md`](SETUP.md)
- **Rules for agents:** [`CLAUDE.md`](CLAUDE.md)
- **Not built yet (Phases 2–4):** [`docs/factory/TODO.md`](docs/factory/TODO.md)

Stack: Nx (pnpm) · NestJS · Postgres · Valkey · Hasura · OpenSearch · Docker Compose · devcontainer sandbox.

```bash
corepack enable && make install
make up          # services for this checkout (per-worktree ports)
make check       # lint, typecheck, unit + integration tests, Hasura checks (nx affected)
make help        # everything else
```

Then in Claude Code: `/pick` (next eligible ticket) or `/pick ENG-123`.

**Status: Phase 1**: one ticket end to end, `/pick` run by hand; agents: triage, advisor, coder, reviewer.

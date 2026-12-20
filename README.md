# software-factory-template

A **software factory hub**: a pure Claude Code setup that turns tickets on your Linear or Jira board (Jira support is being built) into reviewed, tested pull requests in your GitHub repos. It runs locally on each developer's laptop, runs no services, and is never installed into your projects: you link a board and any number of repos to it.

- **Design:** [`docs/factory/SPEC.md`](docs/factory/SPEC.md)
- **Set up:** [`SETUP.md`](SETUP.md) (`make init`)
- **Rules for agents:** [`CLAUDE.md`](CLAUDE.md)
- **Not built yet:** [`docs/factory/TODO.md`](docs/factory/TODO.md)

What's in it: agents (triage, advisor, coder, reviewer), the `/pick` command, hooks (guard, Stop check, agent log), rules, skills for the stack your projects use (NestJS, Hasura v2, PostgreSQL, Valkey, S3, OpenSearch), budgets with a circuit breaker, and a devcontainer for unattended runs.

```bash
nvm use && corepack enable && make install
make init        # tracker, budgets, branch prefix, UI port; checks git, claude and gh
make check       # lint, typecheck and the hub's own tests
make help        # everything else
```

Then start Claude Code in the hub, sign in to Linear with `/mcp`, and run `/pick` (next eligible ticket) or `/pick ENG-123`.

**Status: Phase 1, hub build in progress.** Built: the agents, `/pick` for Linear, hooks, budgets, interim skills. Being built: `make add-project` (board + every repo), the scout and repo profiles, the cross-repo code graph, vendored official skills, the compliance agent and the Factory UI.

# software-factory-template

A **software factory hub**: a pure Claude Code setup that turns tickets on your Linear or Jira board into reviewed, tested, compliant pull requests in your GitHub repos. It runs locally on each developer's laptop, runs no services, and is never installed into your projects: you link a board and any number of repos to it, and keep several projects apart.

- **Design:** [`docs/factory/SPEC.md`](docs/factory/SPEC.md)
- **Set up:** [`SETUP.md`](SETUP.md)
- **Rules for agents:** [`CLAUDE.md`](CLAUDE.md)
- **Why it's built this way:** [`docs/adr/`](docs/adr/README.md)
- **Security model:** [`docs/factory/SECURITY.md`](docs/factory/SECURITY.md)
- **What's next:** [`docs/factory/TODO.md`](docs/factory/TODO.md)

What's in it:
- **Agents:** triage, advisor, coder, reviewer, compliance, scout. You keep four gates: answering questions, approving the plan, merging, releasing.
- **`/pick`** for Linear or Jira: refine a ticket into questions and a plan, then code it in worktrees of the linked repos, tests first, with one linked PR per repo.
- **Context:** one code graph per project across all its repos (graphify, over MCP), so agents read less code.
- **Skills:** official ones from their maintainers, pinned (NestJS, PostgreSQL, Valkey, security review), plus ours for Hasura v2, migrations, S3, OpenSearch and compliance (OWASP, GDPR, SOC 2 / ISO 27001, PCI DSS, HIPAA).
- **Safety:** a guard hook (no pushes to `main`, no force-push, no merge, no deploy, no `.env`, no crossing projects), the Stop hook running each repo's approved checks, budgets with a circuit breaker, `make security`, and compliance evidence in every PR.
- **Factory UI:** `make ui`, a read-only local page: the Factory floor, what needs you, and token usage.

```bash
nvm use && corepack enable && make install
make init                 # the hub: budgets, branch prefix, UI port; checks git, claude, gh
make add-project          # a board (Linear or Jira) and every GitHub repo of one project
make scan P=shop          # the scout proposes each repo's profile; review and merge that PR
make graph P=shop         # the code graph across the repos
make doctor P=shop        # is everything in place?
make claude P=shop        # Claude Code for that project; /mcp to sign in, then /pick
make ui                   # the Factory UI
```

**Status:** Phase 1 is built and passes `make check`. Its last step is yours: one real ticket from Todo to merged on your Linear or Jira board (see `docs/factory/TODO.md`).

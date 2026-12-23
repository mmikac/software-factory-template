# software-factory-template

A **software factory template**: a pure Claude Code setup that turns tickets on your Linear or Jira board into reviewed, tested, compliant pull requests in your GitHub repos. It runs locally on your laptop, runs no services, and is never installed into your projects.

**One factory per project:** clone this template as a new factory, run `make init` to connect one board and all of its repos, and you're set. For another project, make another factory. `make factory-update` brings in later template improvements as a reviewed PR.

- **Design:** [`docs/factory/SPEC.md`](docs/factory/SPEC.md)
- **Set up:** [`SETUP.md`](SETUP.md)
- **Rules for agents:** [`CLAUDE.md`](CLAUDE.md)
- **Why it's built this way:** [`docs/adr/`](docs/adr/README.md)
- **Security model:** [`docs/factory/SECURITY.md`](docs/factory/SECURITY.md)
- **What's next:** [`docs/factory/TODO.md`](docs/factory/TODO.md)

What's in it:
- **`make pick`** takes one ticket through its next step: questions or a plan, then the code in worktrees of the linked repos, tests first, checks, review, and one linked PR per repo with green CI. Plain code does the bookkeeping; models only plan, code and review, so tokens go where judgement is needed.
- **Agents:** advisor, coder, reviewer, compliance, scout. You keep four gates: answering questions, approving the plan, merging, releasing.
- **Questions in a chat, not in comments:** when a ticket is unclear, you answer the advisor's questions in a chat in the Factory UI; only a short note and the final summary go on the ticket.
- **Context:** one code graph across all the project's repos (graphify), kept current, with the API calls between repos in it. Each agent starts from a small pack of the files that matter.
- **Skills:** official ones from their maintainers, pinned (NestJS, PostgreSQL, Valkey, security review), plus ours for Hasura v2, migrations, S3, OpenSearch and compliance (OWASP, GDPR, SOC 2 / ISO 27001, PCI DSS, HIPAA).
- **Safety:** a guard hook (no pushes to `main`, no force-push, no merge, no deploy, no `.env`, clones read-only), the Stop hook running each repo's approved checks, budgets with a circuit breaker, `make security`, and compliance evidence in every PR.
- **Factory UI:** `make ui`, one local page: what needs you, the questions chat, the Factory floor with the live state of the board and PRs, and tokens per step.

```bash
nvm use && corepack enable && make install
make init                 # asks everything once: Linear or Jira, the board, your API key, every repo, compliance, budgets
make scan                 # the scout proposes each repo's profile; review and merge that PR
make graph                # the code graph across the repos
make doctor               # is everything in place?
make ui                   # the Factory UI
make pick                 # in another terminal: the next eligible ticket, or T=SHOP-12
```

**Status:** Phase 1 is built and passes `make check`. Its last step is yours: one real ticket from Todo to merged on your Linear or Jira board (see `docs/factory/TODO.md`).

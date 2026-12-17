# SETUP

One-time setup for a project using this factory (Phase 1: Linear, `/pick` by hand). Design: `docs/factory/SPEC.md`.

## 1. Prerequisites (host)
- Git, GNU Make, Docker with Compose v2 (Docker Desktop, OrbStack, or Docker Engine), ~6 GB free RAM for the services.
- Node.js **24.9+** (`.nvmrc`; `make check` refuses older versions) (Nest 12 is ESM-only; Jest loads it only on Node 24.9+) and Corepack (`corepack enable` gives you the pinned pnpm).
- [Claude Code](https://docs.claude.com/en/docs/claude-code) and the GitHub CLI (`gh`).
- Or use the devcontainer (section 6), which has all of these.

```bash
nvm use          # Node 24 from .nvmrc (or install it another way)
corepack enable
make install
make init        # configure the factory (section 2)
make up          # Postgres, Valkey, Hasura, OpenSearch for this checkout
make check ALL=1 # everything green before you start
```

## 2. `make init`
Answers the per-project questions and writes `factory.config.yaml`. Press Enter to accept a default; `make init ARGS="--defaults"` takes them all.

| Question | Default |
|---|---|
| New project (this checkout) or install into an **existing** repo | new |
| Tracker: `linear` or `jira` (Jira support arrives in Phase 3: the config is written, `/pick` waits) | linear |
| Linear team key (prefix of issue ids, e.g. `ENG`), or Jira site + project key | ENG |
| App graph DB: `none`, `neo4j`, `memgraph` (uncommented in `docker-compose.yml`) | none |
| Backlog tickets refine-only, code only in the active sprint/cycle | yes |
| Tickets in parallel (Phase 2 dispatcher) | 2 |
| Budgets: tokens per ticket, turns per step, fix rounds before the circuit breaker | 2M, 60, 3 |
| Coverage on changed code (Phase 3) | 80% |
| Branch prefix for ticket branches | `claude/` |
| Remove the example `notes` module (new project only) | no |

**New project:** updates this checkout and creates `.env` from `.env.example`. You may also rename the packages in `package.json` (`@factory/source`) and `apps/api/package.json` (`@factory/api`).

**Existing repo:** run `make init` here in the template, choose `existing` and give the repo's path. It copies the agents, skills, rules, commands, hooks, scripts, Makefile, devcontainer, `hasura/` skeleton and docs into it, merges `.mcp.json` and `.gitignore`, and imports the factory rules from your `CLAUDE.md` (`@CLAUDE.factory.md`). It never overwrites your files: where one exists (Makefile, compose, settings, devcontainer…) the factory version is written next to it (`factory.mk`, `docker-compose.factory.yml`, …) and the summary says what to merge. It assumes the spec's stack (Nx + pnpm, NestJS, Hasura); if it finds no `nx.json` it tells you which Makefile targets to adapt. Then run `pnpm add -D -w yaml typescript @types/node` there.

## 3. Linear
### 3.1 Workflow statuses
In *Team settings → Workflow*, create these statuses (names must match `statuses` in `factory.config.yaml`; rename there if yours differ):

| Factory status | Linear status | Type |
|---|---|---|
| todo | `Todo` | Unstarted |
| needs_input | `Needs input` | Started |
| plan_review | `Plan review` | Started |
| ready_for_dev | `Ready for dev` | Unstarted |
| in_progress | `In progress` | Started |
| in_review | `In review` | Started |
| done | `Done` | Completed |
| released | `Released` | Completed |

Keep a **Backlog**-type status (e.g. `Backlog`): tickets there are in scope for refinement. Turn on **Cycles** for the team: tickets in the active cycle are in scope for coding.

### 3.2 Labels
Create three team (or workspace) labels:
- `claude`: the ticket is eligible for the factory
- `claude-working`: lock, set while a `/pick` run owns the ticket (remove it by hand if a run crashed)
- `claude-blocked`: the circuit breaker fired; a human must look

### 3.3 Ticket template
In *Team settings → Templates*, add an issue template named **Factory ticket** (spec 5.5):

```markdown
## Context
Why this matters and who it's for.

## Acceptance criteria
- [ ] Observable behaviour 1
- [ ] Observable behaviour 2

## Questions
(the advisor fills this in; you answer in comments)

## Plan
(the advisor fills this in: approach, files/modules, migrations, risks, alternatives considered)

## Test cases
(the advisor fills this in from the acceptance criteria: unit, integration, e2e)

## Done when
All acceptance criteria pass in QA, docs are updated, and the PR is merged.
```

Good factory tickets are small (one PR), with observable acceptance criteria.

## 4. MCP and auth
### 4.1 Linear API key (agents, headless runs, dispatcher)
The factory signs in to Linear with one **personal API key**, the same way everywhere (no browser sign-in):
1. Linear → *Settings → Security & access → Personal API keys* → create a key.
2. Put it in `.env` (gitignored; `make init` creates it): `LINEAR_API_KEY=lin_api_...`
3. Start Claude Code with **`make claude`** (interactive) or **`make pick T=<ID>`** (headless). Both export only the tracker keys from `.env`; plain `claude` works too if `LINEAR_API_KEY` is already in your shell environment. The devcontainer passes `LINEAR_API_KEY` in from the host's environment.

`.mcp.json` sends it to Linear's hosted MCP server (`https://mcp.linear.app/mcp`) as a Bearer token. Approve the project MCP server when Claude Code asks, then check with `/mcp` that `linear` is connected. Everything the factory does in Linear shows up as you. Agents can't run `make claude`, `make pick` or the loader script (the guard blocks them), so they can't print the key.

Check the tool names with `/mcp`: `.claude/settings.json` pre-allows `mcp__linear__list_issues`, `get_issue`, `list_comments`, `create_comment`, `update_issue`, `create_issue`, `list_issue_statuses`, `list_issue_labels`, `list_cycles`, `list_teams`, `get_team`. If Linear renames a tool, update `settings.json` and the `tools:` lines in `.claude/agents/*.md`.

*Phase 2:* the dispatcher calls Linear's GraphQL API with the same `LINEAR_API_KEY`; graphify gets its own MCP entry. *Phase 3:* Jira uses `JIRA_EMAIL` + `JIRA_API_TOKEN` the same way.

### 4.2 GitHub CLI
```bash
gh auth login     # HTTPS, with repo scope; the coder pushes branches and opens PRs with gh
gh auth status
```
Agents may `gh pr create/view/edit/comment`; `gh pr merge` is denied and blocked by the guard hook.

## 5. GitHub branch protection
*Settings → Branches → Add rule* (or a ruleset) for `main`:
- [x] Require a pull request before merging (at least 1 approval)
- [x] Block force pushes; [x] restrict deletions
- [x] Do not allow bypassing the above settings (also applies to admins)
There is no cloud CI (spec section 1): `make check` runs locally and the Stop hook enforces it. If you add CI later, also require its status check.

The local guard hook (`.claude/hooks/guard.ts`) blocks pushes to `main` and force-pushes too, but branch protection is the real backstop.

## 6. Sandbox (devcontainer)
`.devcontainer/` is Anthropic's reference Claude Code devcontainer with its default-deny firewall, extended for this stack:
- allowed: npm, PyPI, GitHub, Anthropic API, Linear API + MCP, VS Code marketplace, and the host's services (`host.docker.internal`). Add project hosts to `.devcontainer/firewall-extra-domains.txt`.
- Node 24, pnpm (corepack), make, gh, the Hasura CLI, Claude Code.
- **Hard sandbox: no Docker inside.** Agents can't start, stop or touch containers. You start services **on the host**: `make up` in the checkout, and in each ticket worktree before its coding step. Inside the sandbox `make up/down/ps/logs` only tell you to run them on the host, and `make check` verifies the worktree's services answer (on `host.docker.internal`) instead of starting them. `make hasura-check` uses the container's Hasura CLI against the host's Hasura.
- The checkout and `<repo>.worktrees` are mounted at their host paths, so worktree paths are the same inside and outside.

Open with VS Code *Reopen in Container* or `devcontainer up --workspace-folder .`. Unattended runs (`make pick`, Phase 2 dispatcher) must run inside it.

## 7. How the safeguards fit together
| Safeguard | Where |
|---|---|
| Stop hook: `make check` must pass (exit 2), gives up after `max_fix_rounds` consecutive blocks | `.claude/hooks/stop-check.sh` |
| PreToolUse guard: no push to `main`, no force-push, no merge, no prod deploy, no edits/rm outside the worktree, no raw compose, no `.env`, read-only roles stay read-only | `.claude/hooks/guard.ts` |
| Permission allowlist: make, git, gh (no merge), nx, pnpm, budget helper, Linear tools; everything else asks | `.claude/settings.json` |
| Hard sandbox: no Docker in the devcontainer; firewall allowlist | `.devcontainer/` |
| Agent and model usage logged for the dashboard (never blocks) | `.claude/hooks/agent-log.ts`, `scripts/factory/budget.ts` |
| Budget + circuit breaker per ticket (turns, tokens, fix rounds) | `scripts/factory/budget.ts`, `make pick`, `/pick` |
| Isolated env per worktree (compose project + port offset) | `make wt`, `scripts/worktree/` |
| Hook self-tests | `make test-hooks` (runs inside `make check`) |

Unblocking a ticket after the breaker fired: fix or clarify the ticket, remove `claude-blocked`, then `make budget-reset T=<ID>` (agents can't run this).

## 8. First-run checklist
- [ ] `make install && make init && make up && make check ALL=1` is green (on the host)
- [ ] `make env` shows the expected ports; `curl localhost:8080/healthz` says OK
- [ ] Linear statuses, labels and the ticket template exist (section 3)
- [ ] `LINEAR_API_KEY` in `.env`; `make claude` → `/mcp` shows `linear` connected; `gh auth status` OK
- [ ] Branch protection on `main` (section 5)
- [ ] `make wt T=ENG-1 && make wt-clean T=ENG-1` works (use your team key)
- [ ] Create a **small real ticket** from the template with the `claude` label in the active cycle, then:
  1. `make claude` → `/pick <ID>` (or `make pick T=<ID>`) → triage + advisor questions → ticket in `Needs input`
  2. answer in the ticket comments → `/pick <ID>` → plan + test cases → `Plan review`
  3. review the plan; move it to `Ready for dev`
  4. `/pick <ID>` → creates the worktree and tells you to continue there → on the host: `cd <worktree> && make up`, then `make claude` → `/pick <ID>` (or `make pick T=<ID>`) → tests first, code, `make check`, review, PR → `In review`
  5. review and merge the PR → `Done`; `make wt-clean T=<ID>`
- [ ] Phase 1 is done when that ticket went Todo → Needs input → Plan review → Ready for dev → PR → merged, with tests written first and `make check` enforced by the hook (spec section 18).

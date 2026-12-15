# SETUP

One-time setup for a new project created from this template (Phase 1: Linear, `/pick` by hand). Design: `docs/factory/SPEC.md`.

## 1. Prerequisites (host)
- Git, GNU Make, Docker with Compose v2 (Docker Desktop, OrbStack, or Docker Engine), ~6 GB free RAM for the services.
- Node.js **24.9+** (`.nvmrc`; `make check` refuses older versions) (Nest 12 is ESM-only; Jest loads it only on Node 24.9+) and Corepack (`corepack enable` gives you the pinned pnpm).
- [Claude Code](https://docs.claude.com/en/docs/claude-code) and the GitHub CLI (`gh`).
- Or use the devcontainer (section 6), which has all of these.

```bash
corepack enable
make install
make up          # Postgres, Valkey, Hasura, OpenSearch for this checkout
make check ALL=1 # everything green before you start
```

## 2. Make the template yours
- [ ] Rename the workspace package in `package.json` (`@factory/source`) and `apps/api/package.json` (`@factory/api`) if you like. The rest has no project-specific names.
- [ ] `factory.config.yaml` → `linear.team`: your Linear team **key** (the prefix of issue ids, e.g. `ENG`).
- [ ] Keep or delete the example `notes` module (`apps/api/src/app/notes/`, its migration and Hasura table metadata, the seed). It exists to show the conventions and to prove the integration test setup works.
- [ ] Pick the app graph DB when you know it: uncomment Neo4j **or** Memgraph in `docker-compose.yml`.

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
### 4.1 Linear MCP (agents)
`.mcp.json` registers Linear's hosted MCP server (`https://mcp.linear.app/mcp`). In the repo:
```bash
claude
# then, inside Claude Code:
/mcp            # select "linear" → Authenticate (OAuth in the browser)
```
Approve the project MCP server when Claude Code asks. Check the tool names with `/mcp`: `.claude/settings.json` pre-allows `mcp__linear__list_issues`, `get_issue`, `list_comments`, `create_comment`, `update_issue`, `create_issue`, `list_issue_statuses`, `list_issue_labels`, `list_cycles`, `list_teams`, `get_team`. If Linear renames a tool, update `settings.json` and the `tools:` lines in `.claude/agents/*.md`.

*Phase 2:* the dispatcher calls Linear's GraphQL API directly with `LINEAR_API_KEY` (in your gitignored `.env`); graphify gets its own MCP entry.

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

The local guard hook (`.claude/hooks/guard.mjs`) blocks pushes to `main` and force-pushes too, but branch protection is the real backstop.

## 6. Sandbox (devcontainer)
`.devcontainer/` is Anthropic's reference Claude Code devcontainer with its default-deny firewall, extended for this stack:
- allowed: npm, PyPI, GitHub, Anthropic API, Linear API + MCP, VS Code marketplace, and the host's Docker services (`host.docker.internal`). Add project hosts to `.devcontainer/firewall-extra-domains.txt`.
- Node 24, pnpm (corepack), make, gh, Claude Code.
- **Docker-outside-of-Docker:** `make up` inside the container starts the services on your host's Docker. The workspace and `<repo>.worktrees` are mounted at their host paths so compose bind mounts and worktree paths resolve. **Access to the Docker socket is root-equivalent on the host**: an agent that can run arbitrary `docker` commands can escape the sandbox. The guard hook blocks raw `docker`/`docker compose` (only `make` targets), but treat this as defence in depth, not a boundary. If you need a hard boundary, remove the `docker-outside-of-docker` feature and run `make up` on the host instead (services are still reachable through `host.docker.internal`).

Open with VS Code *Reopen in Container* or `devcontainer up --workspace-folder .`. Unattended runs (`claude -p`, Phase 2 dispatcher) must run inside it. Create worktrees (`make wt`) from the same environment you use them in.

## 7. How the safeguards fit together
| Safeguard | Where |
|---|---|
| Stop hook: `make check` must pass (exit 2), gives up after `max_fix_rounds` consecutive blocks | `.claude/hooks/stop-check.sh` |
| PreToolUse guard: no push to `main`, no force-push, no merge, no prod deploy, no edits/rm outside the worktree, no raw compose, no `.env`, read-only roles stay read-only | `.claude/hooks/guard.mjs` |
| Permission allowlist: make, git, gh (no merge), nx, pnpm, budget helper, Linear tools; everything else asks | `.claude/settings.json` |
| Budget + circuit breaker per ticket (turns, tokens, fix rounds) | `scripts/factory/budget.mjs`, `make pick`, `/pick` |
| Isolated env per worktree (compose project + port offset) | `make wt`, `scripts/worktree/` |
| Hook self-tests | `make test-hooks` (runs inside `make check`) |

Unblocking a ticket after the breaker fired: fix or clarify the ticket, remove `claude-blocked`, then `make budget-reset T=<ID>` (agents can't run this).

## 8. First-run checklist
- [ ] `make install && make up && make check ALL=1` is green (on the host or in the devcontainer)
- [ ] `make env` shows the expected ports; `curl localhost:8080/healthz` says OK
- [ ] Linear statuses, labels and the ticket template exist (section 3); `linear.team` set
- [ ] `/mcp` shows `linear` connected; `gh auth status` OK
- [ ] Branch protection on `main` (section 5)
- [ ] `make wt T=ENG-1 && make wt-clean T=ENG-1` works (use your team key)
- [ ] Create a **small real ticket** from the template with the `claude` label in the active cycle, then:
  1. `/pick <ID>` (or `make pick T=<ID>`) → triage + advisor questions → ticket in `Needs input`
  2. answer in the ticket comments → `/pick <ID>` → plan + test cases → `Plan review`
  3. review the plan; move it to `Ready for dev`
  4. `/pick <ID>` → creates the worktree and tells you to continue there → `cd <worktree> && claude "/pick <ID>"` (or `make pick T=<ID>`) → tests first, code, `make check`, review, PR → `In review`
  5. review and merge the PR → `Done`; `make wt-clean T=<ID>`
- [ ] Phase 1 is done when that ticket went Todo → Needs input → Plan review → Ready for dev → PR → merged, with tests written first and `make check` enforced by the hook (spec section 18).

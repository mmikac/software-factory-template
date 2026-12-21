# SETUP

One-time setup of the factory hub on your laptop (Phase 1: Linear or Jira, `/pick` by hand). Design: `docs/factory/SPEC.md`.

The hub is a pure Claude Code setup. It runs no services and is never installed into your projects: you link a board and your GitHub repos to it. Each repo's own checks and CI stay as they are.

> **Phase 1 is built.** What's left is the first real ticket end to end on your board (section 8); `docs/factory/TODO.md` lists what that run must confirm.

## 1. Prerequisites
- Git and GNU Make.
- Node.js **24.9+** (`.nvmrc`; `make check` refuses older versions: the hub's scripts are TypeScript run by Node's type stripping) and Corepack (`corepack enable` gives you the pinned pnpm).
- [Claude Code](https://docs.claude.com/en/docs/claude-code) and the GitHub CLI (`gh`).
- Or use the devcontainer (section 6), which has all of these.

```bash
nvm use          # Node 24 from .nvmrc (or install it another way)
corepack enable
make install
make init        # configure the hub (section 2)
make add-project # link a project: its board and every GitHub repo (section 2.1)
make check       # lint, typecheck and the hub's own tests
```

## 2. `make init`
Asks the questions below, checks that `git`, `claude` and `gh` work and that `gh` is signed in, and writes `factory.config.yaml`. Press Enter to accept a default; `make init ARGS="--defaults"` takes them all.

| Question | Default |
|---|---|
| Backlog tickets refine-only, code only in the active sprint/cycle | yes |
| Tickets in parallel (Phase 2 dispatcher) | 2 |
| Budgets: tokens per ticket, turns per step, fix rounds before the circuit breaker | 2M, 60, 3 |
| Branch prefix for ticket branches | `claude/` |
| Factory UI port | 4310 |

### 2.1 `make add-project` (once per project)
Run it once for each project; there's no limit on projects or repos. It asks:

| Question | Example |
|---|---|
| Project name | `shop` |
| Tracker: `linear` or `jira` | linear |
| Linear team key, or Jira site + project key (the prefix of ticket ids) | `SHOP`, or `acme.atlassian.net` + `SHOP` |
| Every GitHub repo, one per line (URL or `owner/name`), each with a role: api, web, mobile, infra, lib, other | `acme/shop-api` (api) |
| Compliance beyond OWASP: gdpr, soc2-iso27001, pci-dss, hipaa | `gdpr` |
| S3-compatible storage provider | `r2` |

It checks each repo with your `gh` login (reachable, default branch, branch protection, CI) and warns where protection or CI is missing. Then it writes `projects/<name>/project.yaml` and `projects/<name>/.mcp.json` (commit both so your team shares the project) and clones the repos into `<hub>.workspace/<name>/`, next to the hub. Nothing is written into your repos. Non-interactive: `make add-project ARGS="--answers project.json"` (same fields as the questions; see `scripts/factory/add-project.ts`).

### 2.2 Working on a project
- `make claude P=shop` starts Claude Code for that project only: its tracker connection, its repos. **Shortcuts:** with one project, `make claude` is enough; a ticket key finds its project, so `make pick T=SHOP-12` needs no `P`.
- `make projects` lists them. A session never sees another project's files: the guard blocks them.

### 2.3 Repo profiles: `make scan` (once per project, again when a repo's tooling changes)
The scout agent reads each repo and proposes its **profile**: the setup and check commands, what runs only in CI, the conventions, sensitive paths and which skills apply. The profiles arrive as a PR on the hub (`projects/<name>/profiles/<repo>.yaml`) with `approved: false`. Review the commands, set `approved: true`, and merge. The factory never runs a command from an unapproved profile: `/pick` stops at execution until the repos it needs are approved.

### 2.4 Code graph: `make graph`
`make graph [P=shop]` builds one graph over all the project's repos with [graphify](https://github.com/Graphify-Labs/graphify), offline (tree-sitter, no LLM): `pipx install "graphifyy[mcp]"` first (the devcontainer has it). It goes to `<hub>.workspace/<name>/.graph/graph.json`. Agents query it through the project's `graph` MCP server before opening files, so they read less code. `/pick` rebuilds it when it is older than 24 hours. graphify's own `graphify-out/` folders are kept out of git in each clone (`.git/info/exclude`).

### 2.5 Other everyday commands
- `make doctor [P=shop]`: checks Node, git, `claude`, `gh` and its login, graphify, and for the project its tracker and graph servers, each repo (reachable, cloned, profile approved) and the graph's age. Run it after setup and whenever something looks off.
- `make connect NAME=sentry URL=https://… [P=shop]`: adds another tool's hosted MCP server (HTTPS only, no keys in the URL) to the project; sign in with `/mcp`.
- `make security T=SHOP-12`: secret scan of the ticket's diff (plus gitleaks if installed), new high or critical advisories against the base branch's lockfile, and licenses of added dependencies. `/pick` runs it before the compliance agent; evidence goes to `.factory/evidence/<ID>/`.
- `make ui`: the Factory UI on `http://localhost:<ui.port>` (read-only).
- `make skills-update [S=valkey]`: shows what changed upstream in the vendored skills; apply it as a reviewed PR.

## 3. The board (Linear or Jira)
Sections 3.1–3.3 are for Linear; 3.4 says what differs for Jira.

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
In *Team settings → Templates*, add an issue template named **Factory ticket**:

```markdown
## Context
Why this matters and who it's for.

## Acceptance criteria
- [ ] Observable behaviour 1
- [ ] Observable behaviour 2

## Questions
(the advisor fills this in; you answer in comments)

## Plan
(the advisor fills this in: repos, files, checks per repo, migrations, risks, alternatives considered)

## Test cases
(the advisor fills this in from the acceptance criteria)

## Compliance
(the advisor fills this in: standards that apply, personal / card / health data touched, access rules, decisions for a human)

## Done when
All acceptance criteria are covered by tests, the PRs' CI is green, and the PRs are merged.
```

Good factory tickets are small (one PR per repo), with observable acceptance criteria.

### 3.4 Jira
- **Statuses:** add the same statuses to the project's workflow (names as in `statuses`, or map yours with a `statuses:` block in `projects/<name>/project.yaml`). The factory moves tickets with **transitions**, so the workflow must allow: Todo → Needs input; Needs input → Plan review; Plan review → Needs input; Ready for dev → In progress; In progress → Needs input / In review; In review → Done. The simplest is to let every status transition to every other ("All" transitions).
- **Labels:** nothing to create; Jira labels are free text. The factory uses `claude`, `claude-working` and `claude-blocked`.
- **Sprints:** use a Scrum board. Tickets in an open sprint can be coded; tickets with no sprint (backlog) are refined only, while `code_only_in_active_sprint` is true.
- **Template:** Jira has no built-in description templates; paste the template from 3.3 into new factory tickets (or use your team's template app).
- **Sign-in:** Atlassian's MCP server (`https://mcp.atlassian.com/v2/mcp?tools=all`); `/mcp` in Claude Code opens the browser sign-in. Your Atlassian admin may need to allow the Atlassian MCP server for the site.

## 4. MCP and auth
### 4.1 Tracker (MCP sign-in)
Each project's `.mcp.json` connects its tracker's hosted MCP server: Linear (`https://mcp.linear.app/mcp`) or Atlassian for Jira (`https://mcp.atlassian.com/v2/mcp?tools=all`). Start Claude Code for the project (`make claude P=<project>`), run `/mcp` and sign in in the browser. Claude Code keeps the sign-in; everything the factory does in Linear shows up as you.

For headless runs (`claude -p`, the Phase 2 dispatcher) sign in once interactively in the same environment first; the devcontainer keeps Claude Code's config in a volume, so sign in once inside it.

The tracker tools the factory uses are pinned in `scripts/factory/tracker/tools.json`, recorded from each server's published tool list with its source and date; `make check` fails if `.claude/settings.json`, an agent or `/pick` names a tool that isn't in it, and `/pick` stops before touching a ticket if a tool it needs is missing from your session. If a tracker renames a tool, update `tools.json` (with the new source), `settings.json`, the `tools:` lines in `.claude/agents/*.md` and the table in `.claude/commands/pick.md`, and `make check` tells you what you missed. Three Jira tools (`editJiraIssue`, `getTransitionsForJiraIssue`, `transitionJiraIssue`) are not yet confirmed for Atlassian's v2 server: your first `/pick` on Jira confirms them.

**Optional API key:** `LINEAR_API_KEY` in `.env` (gitignored, never read by agents) lets the Factory UI show the full board. Nothing else needs it.

### 4.2 GitHub CLI
```bash
gh auth login     # HTTPS, with repo scope; the coder pushes branches and opens PRs with gh
gh auth status
```
Agents may `gh pr create/view/edit/comment`; `gh pr merge` is denied and blocked by the guard hook.

## 5. GitHub branch protection (every linked repo, and the hub)
*Settings → Branches → Add rule* (or a ruleset) for `main`:
- [x] Require a pull request before merging (at least 1 approval)
- [x] Require status checks to pass (the repo's CI: it runs the tests that need services)
- [x] Block force pushes; [x] restrict deletions
- [x] Do not allow bypassing the above settings (also applies to admins)

Do the same on **the hub's own repo**, with the status check `make check` (from `.github/workflows/check.yml`) required: changes to the factory are reviewed like any other code.

The guard hook (`.claude/hooks/guard.ts`) blocks pushes to `main` and force-pushes too, but it is a guard rail, not a boundary; branch protection is the real backstop. What each layer guarantees: `docs/factory/SECURITY.md`.

## 6. Sandbox (devcontainer)
`.devcontainer/` is Anthropic's reference Claude Code devcontainer with its default-deny firewall:
- allowed: npm, PyPI, GitHub, Anthropic API, Linear API + MCP, VS Code marketplace. Add hosts a project really needs to `.devcontainer/firewall-extra-domains.txt`.
- Node 24, pnpm (corepack), make, gh, python3/pipx (graphify), Claude Code.
- **No Docker inside**, and nothing needs it: the factory runs no services.
- The hub and `<hub>.worktrees` are mounted at their host paths, so worktree paths are the same inside and outside.

Open with VS Code *Reopen in Container* or `devcontainer up --workspace-folder .`. Unattended runs (headless pick, Phase 2 dispatcher) should run inside it.

## 7. How the safeguards fit together
| Safeguard | Where |
|---|---|
| Stop hook: the checks must pass (exit 2), gives up after `max_fix_rounds` consecutive blocks | `.claude/hooks/stop-check.sh` |
| PreToolUse guard: no push to `main`, no force-push, no merge, no prod deploy, no edits/rm outside the worktree, no Docker, no `.env`, read-only roles stay read-only | `.claude/hooks/guard.ts` |
| Permission allowlist: make, git, gh (no merge), pnpm, budget helper, Linear tools; everything else asks | `.claude/settings.json` |
| Sandbox: firewall allowlist, no Docker | `.devcontainer/` |
| Agent and model usage logged for the Factory UI (never blocks) | `.claude/hooks/agent-log.ts`, `scripts/factory/budget.ts` |
| Budget + circuit breaker per ticket (turns, tokens, fix rounds) | `scripts/factory/budget.ts`, headless pick, `/pick` |
| A worktree per ticket on its own branch | `make wt`, `scripts/worktree/` |
| Hook self-tests | `make test` (inside `make check`) |

Unblocking a ticket after the breaker fired: fix or clarify the ticket, remove `claude-blocked`, then `make budget-reset T=<ID>` (agents can't run this).

## 8. First-run checklist
- [ ] `make install && make init && make check` is green
- [ ] `make add-project` linked your project and cloned its repos; `make projects` lists it
- [ ] `make scan` profiles reviewed, approved and merged; `make graph` built
- [ ] `make doctor P=<project>` shows no FAIL
- [ ] Board statuses, labels and the ticket template exist (section 3)
- [ ] `make claude P=<project>`; `/mcp` shows the tracker connected; `gh auth status` OK
- [ ] Branch protection on `main` (section 5)
- [ ] `make wt T=ENG-1 && make wt-clean T=ENG-1` works (use your team key)
- [ ] Phase 1 is done when, with two linked repos, one real ticket goes Todo → Needs input → Plan review → Ready for dev → linked PRs with green CI → merged, tests written first and checks enforced by the hook (spec section 20). Do it once on Linear or Jira, whichever you use.

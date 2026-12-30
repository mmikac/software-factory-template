# SETUP

One-time setup of a factory on your laptop (Phase 1: Linear or Jira, `make pick` by hand). Design: `docs/factory/SPEC.md`.

A factory is a pure Claude Code setup for **one project**: one Linear or Jira board and all of that project's GitHub repos (docs/adr/0010). It runs no services and is never installed into your repos; each repo's own checks and CI stay as they are. For another project, make another factory from the template.

> **Phase 1 is built.** What's left is the first real ticket end to end on your board (section 8); `docs/factory/TODO.md` lists what that run must confirm.

## 1. Prerequisites
- Git and GNU Make.
- Node.js **24.9+** (`.nvmrc`; `make check` refuses older versions: the factory's scripts are TypeScript run by Node, and its state is in Node's built-in SQLite) and Corepack (`corepack enable` gives you the pnpm version pinned in `package.json`; the first command asks once before downloading it: answer yes).
- [Claude Code](https://docs.claude.com/en/docs/claude-code) and the GitHub CLI (`gh`), signed in (`gh auth login`).
- Only if you turn the code graph on (section 2.3): [graphify](https://github.com/Graphify-Labs/graphify) : `pipx install "graphifyy[mcp]==0.9.131"`.
- An API key for your tracker (section 4.1).
- Or use the devcontainer (section 6), which has all of these.

Make the factory: on GitHub, **Use this template** into a new repo, for example `acme/shop-factory`, then clone that. Don't run a project from a clone of the template itself: `project.yaml` and the profiles PR (`make scan`) belong to the factory's own repo, and would end up in the template.

```bash
gh repo clone acme/shop-factory && cd shop-factory
nvm use          # Node 24 from .nvmrc (or install it another way)
corepack enable
make init        # installs the factory's packages, then connects the project (section 2)
make check       # lint, typecheck and the factory's own tests
```

## 2. `make init` (once)
Asks only what it can't know: your board and your repos. It checks the answers, and only then writes anything. Press Enter to accept a default.

| Question | Example / default |
|---|---|
| Project name | the folder name, e.g. `shop` |
| Tracker: `linear` or `jira` | `linear` |
| Linear team key, or Jira site + project key (the prefix of ticket ids) | `SHOP`, or `acme.atlassian.net` (a pasted link works too) + `SHOP` |
| Your tracker API key (typed hidden; signs in and checks the board right away) | see section 4.1 |
| Every GitHub repo, one per line (URL or `owner/name`), each with a type: api, web, mobile, database, docs, infra, lib, other | `acme/shop-api` (api) |

Everything else has a default. Change it any time in the Factory UI: `make ui`, then **Settings** (docs/adr/0016).

| Setting | Default |
|---|---|
| Compliance beyond OWASP: GDPR, SOC 2 / ISO 27001, PCI DSS, HIPAA | none: **switch on what applies to your project before the first ticket** |
| S3-compatible storage provider | Hetzner |
| Write code only in the active sprint or cycle (backlog tickets are refined only) | on |
| Branch prefixes for features, bugs, hotfixes and chores | `feature/`, `bugfix/`, `hotfix/`, `chore/` |
| Budgets: tokens per ticket, turns per step, fix rounds before the circuit breaker | 2M, 60, 3 |
| Factory UI port (used at the next `make ui`) | 4310 |

They are saved in `project.yaml`: commit it to share them.

**Branch names** follow the ticket, e.g. `bugfix/shop-12`: its label or Jira issue type decides (a label wins; a sub-task counts as its parent's type). Bug or defect → `bugfix/`; hotfix or incident → `hotfix/`; chore, maintenance, tech debt or refactoring → `chore/`; anything else, such as Story or Task → `feature/`. On Linear, use labels. If your board uses other names, map them in `project.yaml`: `settings: { git: { ticket_types: { fehler: bugfix } } }`. A ticket keeps the branch it started with.

It checks that `git`, `claude` and `gh` work, and each repo with your `gh` login (reachable, default branch, branch protection, CI), warning where protection or CI is missing. Then it writes, at the factory's root, `project.yaml` (the project; its `settings:` are layered over the template's defaults in `factory.config.yaml`) and `.mcp.json` (the agents' code graph server). **Commit both**, so your team shares the factory. The key goes into `.env` (gitignored, readable by you only). It clones the repos into `workspace/` (gitignored). Nothing is written into your repos. Non-interactive: `make init ARGS="--answers answers.json"` (fields: see `Answers` in `scripts/factory/init.ts`; the key comes from `.env` or the environment).

**Repo types** tell the agents what each repo is for. Two also change how a ticket runs:
- **docs** (or `documentation`): the advisor plans an update here when a ticket changes something the docs describe. A docs repo may have no check commands (`check: []` in its profile), and a ticket that changes only docs needs no automated tests; the review still runs.
- **database** (or `db`): schema changes, migrations and Hasura metadata go here, and every change except a documentation page also gets the compliance review.

**Is it still running?** Every command that can take a while shows a live line:

```
✓ shop-web: code graph 0:12
⠹ [███░░░░░░░] 2/6  1:42  shop-api: code graph · indexing shop-api
```

It has the step, how many there are, the time in this step and what it is doing. The bar counts finished steps, so it can stand still during a long one while the time and the spinner go on. For agents (`make scan`, `make pick`) it shows what the agent does, and after 30 seconds without news also `nothing new for 0:45`. A few minutes of that is normal while a model thinks; if it goes on much longer, stop it with Ctrl-C and run the same command again: `make pick` continues where it was, `make scan` keeps the profiles that are ready. In CI or a pipe you get one plain line per step.

A second `make init` is refused. Later:
- `make add-repo REPO=acme/shop-admin ROLE=web` links one more repo (checked and cloned the same way);
  To change a repo's type, edit its `role` in `project.yaml`;
- `make reset` starts over: it shows what it deletes (`project.yaml`, `.mcp.json`, `profiles/`, `workspace/`, `.factory/`), asks, and then you can run `make init` again. GitHub and the board aren't touched, and the tracker key stays unless you add `KEY=1`. It stops when a ticket's work was never pushed (`FORCE=1` deletes that too);
- `make init-clone` clones any missing repos again (for example on a new laptop);
- `make project` shows the project.

### 2.1 Working on the project
- `make pick T=SHOP-12` takes that ticket through its next step; `make pick` alone takes the next one assigned to you (approved plans first, then tickets with answered questions, then the ones in *Todo*). It plans what is in *Todo*, so keep tickets you do by hand in another status; one in *Ready for dev* without a factory plan is skipped. Run it again after each of your gates:

| Ticket is in | `make pick` |
|---|---|
| Todo, or Needs input with the questions answered | plans it → *Plan review*, or asks questions → *Needs input* |
| Plan review | waits: move it to *Ready for dev* to approve; or comment what to change and move it to *Todo* |
| Ready for dev | codes, checks, reviews, opens the PRs, waits for CI → *In review* |
| In review | fixes what a GitHub review with "Request changes" asks for; notices the merge and cleans up |

- It is safe to stop and run again: it continues where it was.
- `make claude` starts Claude Code in the factory with the code graph, for your own questions. It has no access to the board.
- Edits happen only in the factory's files and in ticket worktrees (`workspace/.worktrees/<ID>/<repo>`); the clones in `workspace/<repo>` are read-only. The guard enforces this.

### 2.2 Repo profiles (optional while `make scan` is off)
`make scan` is **off** by default for now (docs/adr/0017), and the factory works without it: a repo without an approved profile is checked only by its own CI on the PR. The factory says so on the ticket, and warns when a repo has no CI either.

It is worth writing a small profile by hand, so that problems are found and fixed before the PR, and the coder can run the tests it writes. For a repo called `api`, create `profiles/api.yaml`:

```yaml
repo: api
approved: true
setup: ["pnpm install --frozen-lockfile"]   # once in each ticket's new worktree
check: ["pnpm lint", "pnpm test"]           # need no database or other service
ci_only: ["integration tests"]              # optional: what only its CI can run
```

These commands run on your machine. Commit the file, so your team has it too; `make doctor` shows which repos have one.

**With `make scan` on** (`scan: { enabled: true }` under `settings:` in `project.yaml`), a scout writes the profiles instead, and a repo without an approved one can't be coded in.

A scout agent reads each repo, three at a time, and proposes its **profile**: the setup and check commands, what runs only in CI, the conventions, sensitive paths and which skills apply. The profiles arrive as a PR on the factory (`profiles/<repo>.yaml`) with `approved: false`. Review the commands, set `approved: true`, and merge. The factory never runs a command from an unapproved profile: `make pick` stops at coding until the repos it needs are approved. `make scan R=api,web` scans only those.

Each profile records the commit it was made at (`scanned`), so running `make scan` again reads only repos with new commits, and goes on after a failure with the repos that are missing. A new commit alone is no reason to scan: do it when the setup or check commands change. `make scan ARGS=--all` reads the repos anyway.

### 2.3 Code graph: `make graph` (off for now)
`make graph` is **off** by default for now (docs/adr/0017): agents find code with search, which costs some more tokens. To turn it on, install graphify (section 1), set `graph: { enabled: true }` under `settings:` in `project.yaml`, and run `make graph`. Then:

`make graph` builds one graph over all the project's repos with [graphify](https://github.com/Graphify-Labs/graphify), offline (tree-sitter, no LLM). It goes to `workspace/.graph/graph.json`. It includes calls between your repos over HTTP and GraphQL (docs/adr/0015). From it the factory builds the short list of files each agent starts from, and agents ask it precise questions through the `graph` MCP server. `make pick` keeps it current: only repos with new commits are indexed again. `make graph ARGS=--all` rebuilds everything. graphify's own `graphify-out/` folders are kept out of git in each clone (`.git/info/exclude`).

### 2.4 Questions: the chat in the Factory UI
When the advisor needs answers before it can plan, `make pick` posts one short note on the ticket (the questions, and that they are answered in the factory) and sets *Needs input*. Open `make ui`: the ticket is under **Needs you**. Answer in the chat; ask the advisor anything about the questions. When everything is clear, press **Resolve…**: the advisor drafts a summary, you edit it and post it, as one comment, on the ticket. Then press **Write the plan** (or run `make pick T=SHOP-12`) and the advisor writes it. A teammate can also answer in a ticket comment: move the ticket to *Todo* and the advisor reads it. Each chat message is an advisor run and counts against the ticket's budget.

### 2.5 Other everyday commands
- `make doctor`: checks Node, git, `claude`, `gh` and its login, graphify, the tracker key, the board and its statuses, the graph, and each repo (reachable, cloned, profile approved). Run it after setup and whenever something looks off.
- `make connect NAME=sentry URL=https://…`: adds another tool's hosted MCP server (HTTPS only, no keys in the URL); sign in with `/mcp`.
- `make security T=SHOP-12`: secret scan of the ticket's diff (plus gitleaks if installed), new high or critical advisories against the base branch's lockfile, and licenses of added dependencies. `make pick` runs it on every change; evidence goes to `.factory/evidence/<ID>/`.
- `make ui`: the Factory UI on `http://localhost:<ui port>`: what needs you, your tickets, the questions chat, the floor, tokens per step. The button next to a ticket takes it through its next step, the same as `make pick T=<ID>`, one ticket at a time. *Stop* ends it, and so does Ctrl-C on `make ui`; starting it again continues. Sub-tickets are listed under their parent, with what blocks what (docs/adr/0018).
- **Autopilot** (the switch at the top right of the Factory UI): plans the tickets in `Todo` and builds the plans you moved to `Ready for dev`, one at a time, while `make ui` runs. It stops planning while 3 tickets wait for you (*Settings*), and turns itself off when you press *Stop* or two runs in a row fail. Keep tickets you do yourself out of `Todo`. It is off each time you start `make ui`, and pauses while the laptop sleeps (docs/adr/0019). While it runs it copies the state of the board and the PRs every minute (`ui.sync_seconds`); `make sync` does it once.
- `make skills-update [S=valkey]`: shows what changed upstream in the vendored skills; apply it as a reviewed PR.

### 2.6 Template updates: `make factory-update`
The first time, give the template's URL: `make factory-update TEMPLATE=https://github.com/<owner>/software-factory-template.git`; after that, `make factory-update`. It merges the template's latest `main` on a new branch (`chore/template-update-<date>`), keeps your `project.yaml`, `.mcp.json` and `profiles/`, installs dependencies if needed and runs `make check`. Review it, push the branch and merge it as a PR. Don't edit the template's own files in a factory: local changes to them become merge conflicts (docs/adr/0012).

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
The factory takes every open ticket **assigned to you**; no label is needed for that. To take only some, set *Only tickets with this label* in `make ui` › Settings, for example to `claude`.

Create two team (or workspace) labels, which the factory sets itself:
- `claude-working`: lock, set while a `make pick` owns the ticket (remove it by hand if a run crashed)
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
(the advisor asks; you answer in the Factory UI chat, and the summary of the answers is posted here as a comment)

## Plan
(the advisor fills this in: repos, files, checks per repo, migrations, risks, alternatives considered)

## Test cases
(the advisor fills this in from the acceptance criteria)

## Compliance
(the advisor fills this in: standards that apply, personal / card / health data touched, access rules, decisions for a human)

## Done when
All acceptance criteria are covered by tests, the PRs' CI is green, and the PRs are merged.
```

Good factory tickets are small (one PR per repo), with observable acceptance criteria. If a ticket has no list of them, the advisor drafts it from the ticket in a section *Acceptance criteria (drafted)*, and moving the ticket to *Ready for dev* approves the draft together with the plan: read it first. When it would have to guess, it asks you instead.

### 3.4 Jira
- **Statuses:** add the same statuses to the project's workflow (names as in `statuses`, or map yours with `settings: { statuses: … }` in `project.yaml`). The factory moves tickets with **transitions**, so the workflow must allow them. The simplest is to let every status be reached from any other ("Allow all statuses to transition to this one"). Otherwise it needs:
  - the factory: Todo → Needs input / Plan review; Needs input → Plan review; Ready for dev → Plan review / In progress; In progress → Needs input / In review; In review → In progress / Needs input;
  - you: Needs input → Todo / Ready for dev; Plan review → Todo / Ready for dev; In review → Done.
- **Labels:** nothing to create; Jira labels are free text. The factory sets `claude-working` and `claude-blocked` itself.
- **Sprints:** use a Scrum board. Tickets in an open sprint can be coded; tickets with no sprint (backlog) are refined only, while `code_only_in_active_sprint` is true.
- **Template:** Jira has no built-in description templates; paste the template from 3.3 into new factory tickets (or use your team's template app).
- **Key:** see 4.1. Jira Cloud only.

## 4. Keys and sign-in
### 4.1 Tracker API key
The factory's own code reads and updates tickets through the tracker's API (docs/adr/0013); `make init` asks for the key and saves it in `.env`.
- **Linear:** *Settings → Security & access → Personal API keys*. Give it read and write, limited to the project's team.
- **Jira Cloud:** an API token from <https://id.atlassian.com/manage-profile/security/api-tokens>, with the email you sign in with. Use **Create API token**, not the one *with scopes*: a scoped token works only through Atlassian's gateway, which also needs `cloud_id` under `board:` in `project.yaml`.

If it says **no answer**, the key was never checked: the message gives the reason (a misspelled site, no connection, or a company proxy or VPN whose certificate Node doesn't trust: `export NODE_USE_SYSTEM_CA=1`). `make init` keeps the key and asks for the site again.

Everything the factory does on the board shows up as you. Agents never get the key and have no tracker tools. To change it, edit `.env` and run `make doctor`.

### 4.2 GitHub CLI
```bash
gh auth login     # HTTPS or SSH, whichever you use
gh auth status
```
This is the only GitHub sign-in. The factory's own git commands (clone, fetch, push) use it too: over SSH with your keys if `gh` is set to SSH, otherwise over HTTPS with `gh`'s login. They never ask for a username or password. To switch: `gh config set git_protocol ssh --host github.com`. The git commands you type yourself follow your own git setup; `gh auth setup-git` makes HTTPS ones use the `gh` login as well.

In a `make pick`, code pushes the branch and opens the PRs after the checks and the review; the agents are blocked from doing it. `gh pr merge` is denied everywhere.

## 5. GitHub branch protection (every linked repo, and the factory)
*Settings → Branches → Add rule* (or a ruleset) for `main`:
- [x] Require a pull request before merging (at least 1 approval)
- [x] Require status checks to pass (the repo's CI: it runs the tests that need services)
- [x] Block force pushes; [x] restrict deletions
- [x] Do not allow bypassing the above settings (also applies to admins)

Do the same on **the factory's own repo**, with the status check `make check` (from `.github/workflows/check.yml`) required: changes to the factory are reviewed like any other code.

The guard hook (`.claude/hooks/guard.ts`) blocks pushes to `main` and force-pushes too, but it is a guard rail, not a boundary; branch protection is the real backstop. What each layer guarantees: `docs/factory/SECURITY.md`.

## 6. Sandbox (devcontainer)
`.devcontainer/` is Anthropic's reference Claude Code devcontainer with its default-deny firewall:
- allowed: npm, PyPI, GitHub, Anthropic API, the Linear and Jira APIs, VS Code marketplace. With Jira, add your site (`acme.atlassian.net`). Add hosts a project really needs to `.devcontainer/firewall-extra-domains.txt`.
- Node 24, pnpm (corepack), make, gh, python3/pipx (graphify), Claude Code.
- **No Docker inside**, and nothing needs it: the factory runs no services.
- The factory (with its `workspace/` of clones and ticket worktrees) is mounted at its host path, so git worktree paths are the same inside and outside.

Open with VS Code *Reopen in Container* or `devcontainer up --workspace-folder .`. Unattended runs (`make pick`, autopilot) should run inside it.

## 7. How the safeguards fit together
| Safeguard | Where |
|---|---|
| The repo checks must pass before a review or a PR | `scripts/factory/workflow.ts`; in your own sessions the Stop hook, `.claude/hooks/stop-check.sh` |
| PreToolUse guard: no push to `main`, no force-push, no merge, no prod deploy, no edits/rm outside the worktree, no Docker, no `.env`, read-only roles stay read-only | `.claude/hooks/guard.ts` |
| Permission allowlist: make, git, gh (no merge), pnpm, graph; everything else asks | `.claude/settings.json` |
| Sandbox: firewall allowlist, no Docker | `.devcontainer/` |
| Agents hold no tracker key and can't push or open PRs in a `make pick` | `scripts/factory/claude.ts`, `.claude/hooks/guard.ts` |
| Budget + circuit breaker per ticket (turns, tokens, fix rounds) | `scripts/factory/budget.ts`, checked around every agent run |
| A worktree per ticket on its own branch | `make wt`, `scripts/worktree/` |
| Hook self-tests | `make test` (inside `make check`) |

Unblocking a ticket after the breaker fired: fix or clarify the ticket, run `make budget-reset T=<ID>` (agents can't), remove `claude-blocked`, and move the ticket to Todo (new plan) or Ready for dev (same plan).

## 8. First-run checklist
- [ ] `make init && make check` is green
- [ ] `make init` linked the board and every repo, and cloned them; `project.yaml` and `.mcp.json` committed
- [ ] `profiles/<repo>.yaml` for each repo whose checks should run here (section 2.2)
- [ ] `make doctor` shows no FAIL
- [ ] Board statuses, labels and the ticket template exist (section 3)
- [ ] Branch protection on `main` (section 5)
- [ ] `make wt T=ENG-1 && make wt-clean T=ENG-1` works (use your team key)
- [ ] Phase 1 is done when, with two linked repos, one real ticket goes Todo → Needs input (answered in the UI chat, summary on the ticket) → Plan review → Ready for dev → linked PRs with green CI → merged, tests written first and checks enforced by the hook (spec section 20). Do it once on Linear or Jira, whichever you use.

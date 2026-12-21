# Software Factory — Specification

A local **factory hub** that turns tracker tickets into reviewed, tested, compliant and documented pull requests in the repos you link to it, using Claude Code agents. Each developer runs their own hub on their laptop; there is no cloud CI. Nothing from the factory is installed into the project repos.

Planning board: https://claude.ai/artifact/27D1w3TfmRwJEcTEk7AQxq

---

## 1. Principles

1. **The tracker is the single entry point.** Tickets, questions, plans, decisions and status live in Linear or Jira. Nothing starts without a ticket.
2. **Projects are linked, not modified.** The hub links one board and any number of GitHub repos. Project repos only ever receive normal pull requests; no factory files are committed into them.
3. **Humans own the gates:** approving each repo profile, answering questions, approving the plan, merging each PR and promoting to production. Agents never merge, never deploy to production and never push to `main`.
4. **Tests come from approved acceptance criteria**, and are written before the code.
5. **Every agent follows best practice, security and compliance.** OWASP secure coding applies everywhere; GDPR, SOC 2 / ISO 27001 and PCI DSS / HIPAA apply where the project switches them on. Every PR carries the evidence.
6. **One role per agent**, each on the cheapest model that can do the job and with the fewest tools it needs.
7. **Context comes from the graph first.** Agents query one code graph across all linked repos before opening files, to save tokens and see cross-repo links.
8. **Fail safe.** Budgets, circuit breakers and a sandbox mean a bad run stops and asks instead of looping or doing damage.
9. **Build it in phases.** Each phase must work end to end before the next one starts.

---

## 2. How it fits together

```
 Linear / Jira board  ──(1 MCP connection per project)─┐
                                                       ▼
 GitHub repos (e.g. 5)  ◄──clone / PR──  FACTORY HUB (your laptop)
   org/api, org/web, …                   ├─ config: board, repos, compliance, budgets
                                         ├─ repo profiles (scanned, human-approved)
                                         ├─ code graph across all repos (graphify)
                                         ├─ agents, skills, rules, hooks (loaded from the hub)
                                         ├─ workspace: clones + one worktree per ticket per repo
                                         └─ Factory UI (localhost): board, details, attention, usage
```

| Area | Choice |
|---|---|
| Hub | Its own repo, created from this template. Shared by the team (projects, profiles, rules reviewed by PR); each developer runs it locally with their own keys |
| Projects | Any number per hub, each fully separate: its own board, repos, workspace, graph, profiles, budgets and metrics (section 5.1) |
| Tracker | Linear or Jira per project, one board per project, connected through the tracker's MCP server by `make init` |
| Code | GitHub repos linked to the project (any number); access through `gh` / a GitHub App scoped to those repos |
| Main stack (skills only) | NestJS, Hasura v2, PostgreSQL, Valkey, S3-compatible object storage, OpenSearch: knowledge for the agents, not services the factory runs. Each repo's own setup, checks and CI run its services |
| Code graph | graphify (`graphifyy` on PyPI): MCP server, one graph over all linked repos, rebuilt on fetch |
| Sandbox | devcontainer based on Anthropic's reference Claude Code devcontainer, with its firewall, for unattended runs. The factory runs no services and no Docker |
| Factory UI | React single-page app + thin local server in the hub, localhost, read-only with links out (section 14). Phase 1 |
| Compliance | OWASP + secure coding always; GDPR, SOC 2 / ISO 27001, PCI DSS / HIPAA per project (section 12) |

---

## 3. Hub layout

```
factory-hub/
├── CLAUDE.md                    # Rules every agent follows, in every repo
├── SETUP.md                     # Install, connect, first ticket
├── factory.config.yaml          # Hub settings: budgets, models, statuses, labels, UI
├── projects/
│   └── <project>/
│       ├── project.yaml         # Tracker, board, keys, repos, compliance (written by make add-project)
│       ├── .mcp.json            # This project's tracker MCP + its graph's MCP
│       └── profiles/<repo>.yaml # Repo profile from the scout, approved by PR (section 6)
├── .claude/                     # Loaded into every agent session, whatever repo it works in
│   ├── settings.json            # Hooks + permission allowlist
│   ├── agents/                  # One .md per role (section 8)
│   ├── skills/                  # Stack + compliance knowledge, loaded on demand (section 9)
│   ├── rules/                   # Conventions, path-scoped (section 9)
│   ├── commands/                # /pick, /scan, /release
│   └── hooks/                   # guard, stop-check, agent-log
├── tools/factory-ui/            # Factory UI (section 14)
├── scripts/
│   ├── factory/                 # init, add-project, budget, pick, tracker + GitHub adapters, dispatcher (Phase 2)
│   ├── workspace/               # clones and per-ticket worktrees
│   └── graph/                   # graphify build and refresh across repos
├── .devcontainer/               # Sandbox for unattended agents
└── .factory/                    # Local runtime state, gitignored: runs, locks, budgets, metrics, evidence
```

The **workspace** (clones and worktrees) lives next to the hub: `<hub>.workspace/<project>/<repo>/` for clones and `<hub>.workspace/<project>/tickets/<ID>/<repo>/` for worktrees.

What's shared and what's personal:

| Shared (committed in the hub, reviewed by PR) | Personal (local, never committed) |
|---|---|
| `factory.config.yaml`, `projects/*/project.yaml`, profiles, agents, skills, rules, hooks, UI | `.env` (tracker key, GitHub token), `.factory/` (runs, metrics, budgets, evidence drafts), the workspace, `CLAUDE.local.md`, `.claude/settings.local.json` |

---

## 4. Setup: `make init` and `make add-project`

`make init` asks for **everything the factory needs to work**, tests each answer, and ends with a working setup: nothing has to be set up by hand afterwards. It has two levels. Every question has a default; `ARGS=--answers file.yaml` runs it unattended.

### 4.1 Once per laptop (`make init`, first part)

| Step | Asks | Checks |
|---|---|---|
| 1. Claude Code | — | Version; installs the factory's agents, skills, hooks and commands |
| 2. GitHub | `gh` login | Can clone, push a branch and open a PR |
| 3. Defaults | Model per agent; tokens per ticket, turns per step, fix rounds; branch prefix | — |
| 4. UI | Port for the Factory UI | Port is free |

Then it runs the per-project steps for the first project.

### 4.2 Once per project (`make add-project`, as often as you like)

| Step | Asks | Checks |
|---|---|---|
| 1. Name | Project name, e.g. `shop` | Unique in this hub |
| 2. Tracker | `linear` or `jira`; connects that tracker's **MCP server** for this project (you sign in once) | Connection works |
| 3. Board | Linear team, or Jira site + project | The `claude` labels and the factory statuses exist; offers to create the missing ones |
| 4. You | — | Finds your user, so only tickets assigned to you are taken; shows how many there are now |
| 5. Repos | **Every GitHub repo of the project, any number**: paste URLs, or pick from your account or org; each repo's role (api, web, mobile, infra, lib) | Clone and push access per repo |
| 6. Repo safety | — | Default branch, branch protection on `main`, CI running on PRs; warns where missing |
| 7. Compliance | OWASP (always); GDPR, SOC 2 / ISO 27001, PCI DSS / HIPAA on or off; where sensitive data lives (PII, card, health) | — |
| 8. Storage | S3 provider (AWS, R2, Spaces, Hetzner, MinIO, other), for the skills and the plan | — |
| 9. Scan | — | Clones every repo, builds **this project's** code graph, runs the scout, opens the profiles PR on the hub |
| 10. Smoke test | — | Reads one ticket, checks every repo, runs one graph query; prints `make claude P=<project>` and `make ui` |

Secrets stay out of git: the tracker sign-in is held by Claude Code's MCP connection; an optional `GH_TOKEN` goes in the gitignored `.env`. Other tools (Sentry, Slack, …) are added later per project as MCP servers with `make connect P=<project>`.

---

## 5. Project and routing

`projects/<project>/project.yaml`:

```yaml
name: shop
tracker: linear                 # linear | jira
board: { team: ENG }            # Jira: { site: example.atlassian.net, project: SHOP, board: 12 }
repos:
  - { repo: org/shop-api,   role: api,    default: true }
  - { repo: org/shop-web,   role: web }
  - { repo: org/shop-admin, role: web }
  - { repo: org/shop-mobile, role: mobile }
  - { repo: org/shop-infra, role: infra }
routing:
  label_prefix: "repo:"         # label repo:shop-web pins a repo; several labels = multi-repo
compliance: [owasp, gdpr, soc2]  # owasp is always on
data_classes:                   # where sensitive data lives; drives compliance checks
  pii: ["org/shop-api:src/app/customers/**", "org/shop-api:hasura/**"]
storage: { s3: { provider: r2 } }
```

**Which tickets a developer's hub takes:** label `claude`, **assigned to the key's owner**, and in the active cycle/sprint or the backlog. The `claude-working` lock label stays as a second guard.

**Which repos a ticket touches:** `repo:` labels if present; otherwise triage proposes repos from the ticket text and the code graph, and the advisor confirms them in the plan. If unclear, the advisor asks in `Needs input`. A ticket may touch several repos.

---

### 5.1 Several projects, context never mixed

A hub holds any number of projects (for example 5), worked on independently. Everything that carries context is per project:

| Per project | How it stays separate |
|---|---|
| Code and branches | `<hub>.workspace/<project>/`: clones and worktrees of that project's repos only |
| Code graph | One graph per project; an agent can query only the graph of the project it runs in |
| Tickets | That project's own board; the factory takes tickets only from it |
| Tracker connection | Its own MCP connection, named after the project (two Linear or Jira workspaces are two connections) |
| Profiles, budgets, metrics, runs | `projects/<project>/` and `.factory/<project>/` |
| Claude Code session | `make claude P=<project>` starts Claude Code in the hub with only that project's MCP servers (`--strict-mcp-config`) and workspace (`--add-dir`), and sets `FACTORY_PROJECT`, which the guard uses to block every path of another project. Claude Code's own auto-memory is per working folder, so it is shared at hub level: project facts belong in the project's files and tracker, not in memory |
| Edits | The guard hook blocks reads and edits outside the current project's folder |

Shared by all projects: only the factory itself (agents, skills, rules, hooks) and the default budgets. The UI has a project picker and a Factory floor per project. In Phase 2 the dispatcher runs each ticket in its own project's folder.

---

## 6. Repo profiles (the scout)

For each linked repo, the read-only **scout** agent reads the repo once and writes `profiles/<repo>.yaml`:

| Field | Found from |
|---|---|
| Language, package manager, monorepo tool, Node version | lockfiles, `package.json`, `nx.json`, `.nvmrc` |
| `setup`, `check`, `test`, `test_int`, `lint`, `typecheck`, `e2e` commands | Makefile, package scripts, CI config (`.github/workflows`) |
| Services the repo's tests need (so the plan knows which checks only CI can run) | compose files, CI service containers |
| Skills that apply | section 7 |
| Conventions | the repo's own `CLAUDE.md` / `AGENTS.md`, lint config, existing code |
| Sensitive paths (auth, migrations, PII, payments, infra) | layout + `data_classes`; drives review routing and compliance |
| Links to other repos (API clients, shared libs, events) | code + graph |

**The profile is a human gate.** The scout opens the profiles as a PR on the hub; a repo is only used after you merge it. The profile's `check` is that repo's local quality gate (the Stop hook runs it): the commands that need no services, such as lint, types and unit tests. Anything that needs services runs in the repo's own CI on the PR, and the factory waits for it to be green. A wrong profile means a wrong gate. The scout re-runs when CI config or build files change and proposes the diff as a PR.

---

## 7. Skills for the main stack

The stack is **knowledge, not services**. Skills are reused from the official skill repos of each tool where they exist, copied unmodified into `.claude/skills/<name>/` with their license, and pinned in `.claude/skills/vendor.lock.json` (repo, commit, license, content hash; `make check` fails if a vendored skill changes). Our local guidance goes in an overlay, `.claude/rules/skills.md` (always loaded): which skill applies to which area, the overrides (no services, no live databases, data access follows the repo, no telemetry, security skills report and don't fix), and house conventions. `make skills-update` shows upstream changes, applied as a reviewed PR. Nothing is installed straight from upstream: a skill runs with the agent's permissions, so each import is reviewed, and skills that ship scripts are not vendored.

| Area | Source |
|---|---|
| NestJS | nestjs/agent-skills (MIT): nestjs, nestjs-feature, nestjs-testing, nestjs-data, nestjs-auth, nestjs-production |
| PostgreSQL | supabase-postgres-best-practices (MIT); design-postgres-tables, postgres-database-migration (timescale/pg-aiguide, Apache-2.0); ours: postgres-migrations (the migration gate) |
| Valkey | valkey (valkey-io/valkey-skills, BSD-3) |
| Security and review | sentry-security-review, gha-security-review, find-bugs (getsentry/skills, Apache-2.0); sharp-edges, differential-review (trailofbits/skills, CC-BY-SA 4.0, kept unmodified) |
| Hasura v2, S3, OpenSearch, compliance | written by us: hasura, s3, opensearch, owasp-secure-coding, gdpr, soc2-iso27001, pci-dss, hipaa |

Not vendored, and why: the official OpenSearch skill starts Docker; MinIO's targets the `mc` admin CLI, not application code; Cloudflare's security audit and Sentry's skill-scanner ship scripts; Redis' adds little over Valkey's.

---

## 8. Agents (`.claude/agents/`)

Each agent is one Markdown file with frontmatter (`name`, `description`, `tools`, `model`) and a focused prompt. Reviewers are read-only. **All agents follow `CLAUDE.md`, the rules and the compliance baseline** (section 12), whatever repo they work in.

| Agent | Model | Job | Tools / access | Phase |
|---|---|---|---|---|
| triage | haiku | Finds my eligible tickets; checks completeness and size; proposes repos | Tracker MCP (read, label), graph | 1 |
| scout | sonnet | Scans a repo into a profile; refreshes it | Read-only code, graph | 1 |
| advisor | opus | Questions; plan per repo; test cases from acceptance criteria; flags compliance impact; splits big tickets | Tracker MCP, graph, read-only code | 1 |
| coder | sonnet | Tests first, then code, in each repo's worktree; fixes failures | Edit/Write in the ticket's worktrees, Bash (make, git, profile commands), graph | 1 |
| reviewer | opus | Correctness, conventions, design; tests really cover the acceptance criteria; cross-repo consistency | Read-only code, graph, profile `test` | 1 |
| compliance | opus | Secure-code review (OWASP) and the project's standards; checks scan results; writes the evidence section of each PR | Read-only code, graph, `make security` | 1 |
| qa | sonnet | Checks the acceptance tests pass in each repo's CI; evidence | CI results, `gh` | 2 |
| performance | sonnet | Only when the diff touches queries or hot paths | Read-only code, graph | 2 |
| docs | sonnet | Updates each repo's docs in the same PR | docs folders, graph | 2 |
| release | sonnet | Changelog, tags, staging deploy, rollback | git, gh, deploy targets | 4 |

---

## 9. Skills and rules

**Skills** (`.claude/skills/`) are loaded only when a task needs them. Vendored ones come from their maintainers (section 7); ours are written from the **official documentation** of the version in use, with best practice, security notes and links to the docs. The table lists the areas; the skill names are in section 7.

| Skill | Covers |
|---|---|
| nestjs | Modules, DI, controllers/services/repositories, DTO validation, config, errors, guards, testing |
| hasura-v2 | Metadata as code, permissions (row + column), actions, event triggers, remote schemas, migrations, `hasura metadata apply`/consistency |
| postgresql | Schema design, indexes, query plans, transactions and locking, reversible migrations, destructive-change gate, row-level security |
| valkey | Key naming, TTLs, cache-aside and invalidation, locks, rate limits, streams/queues, eviction |
| s3 | S3-compatible storage (provider from `project.yaml`): presigned URLs, multipart uploads, bucket policies, encryption, lifecycle, no public buckets |
| opensearch | Mappings as code, aliases and zero-downtime reindex, queries, security plugin, test fixtures |
| owasp-secure-coding | OWASP Top 10 / ASVS: input validation, authn/authz, secrets, injection, SSRF, logging without sensitive data, dependency hygiene |
| gdpr | Personal data inventory, minimisation, retention and deletion, consent, data subject requests, logging/PII |
| soc2-iso27001 | Change management evidence, access control, segregation of duties, audit trail, incident hooks |
| pci-dss | Card data scope, tokenisation, no PAN in logs/DB, encryption, access logging |
| hipaa | PHI handling, minimum necessary, audit logs, encryption at rest/in transit |

**Rules** (`.claude/rules/`, path-scoped, one file per topic): TypeScript, API modules, database, testing, git, security. The repo's own `CLAUDE.md` and the profile's conventions are added on top; where they conflict, the repo's rules win for style and the hub's rules win for safety and compliance.

---

## 10. Workflow

### 10.1 Refinement (in the tracker, no code)

| # | Step | Who | Status after |
|---|---|---|---|
| 1 | Ticket with the `claude` label, assigned to a developer, in the active cycle or the backlog | You | `Todo` |
| 2 | Pick up: `/pick` (Phase 1) or the dispatcher (Phase 2) finds my eligible tickets; triage checks completeness and size and proposes repos | triage | — |
| 3 | Questions as ticket comments, including compliance questions (e.g. "is this field personal data?") | advisor | `Needs input` |
| 4 | Answer in the comments | You | — |
| 5 | Plan per repo, test cases from the acceptance criteria, compliance impact, merge order for multi-repo tickets; written into the ticket description | advisor | `Plan review` |
| 6 | Approve the plan and test cases | You | `Ready for dev` |

### 10.2 Execution (code)

| # | Step | Who | Status after |
|---|---|---|---|
| 7 | Worktree per repo the ticket touches | hub | `In progress` |
| 8 | Failing tests first from the test cases, then the code, in each repo | coder | — |
| 9 | Each repo's profile `check` (lint, types, unit tests, secret + dependency scans), enforced by the Stop hook; then the repo's CI on the PR (integration tests and anything that needs services) | hook, CI | — |
| 10 | Review: reviewer always; compliance always (OWASP + project standards); performance by diff (Phase 2) | reviewer, compliance | — |
| 11 | PR per repo: plan, test results, review notes, **compliance evidence**; PRs link to each other and the ticket | coder | `In review` |
| 12 | Merge each PR in the planned order | You | `Done` |

**Fix loop:** failed checks or reviews go back to step 8. After **3 failed rounds** the agent stops, posts what failed and moves the ticket to `Needs input` with `claude-blocked`.

### 10.3 Release (Phase 4)

Changelog and tags per repo, staging deploy with migrations, smoke tests, **your approval for production**, health watch with automatic rollback; failures become tickets.

---

## 11. Tracker and GitHub integration

**Tracker adapter** (`scripts/factory/tracker/`), used by the hub scripts and the UI with no LLM; agents use the tracker's MCP server:

```ts
interface TrackerAdapter {
  me(): Promise<User>;                                // key owner
  listEligible(scope: Scope): Promise<Ticket[]>;      // claude label + assigned to me + cycle/backlog
  getTicket(id: string): Promise<TicketDetail>;
  comment(id: string, body: string): Promise<void>;
  setStatus(id: string, status: FactoryStatus): Promise<void>;
  writePlan(id: string, plan: string): Promise<void>;
  addLabel(id: string, label: string): Promise<void>;
  removeLabel(id: string, label: string): Promise<void>;
  createTicket(input: NewTicket): Promise<string>;
  url(id: string): string;                            // deep link for the UI
}
```

- **Auth: the tracker's MCP server**, connected per project by `make add-project`; you sign in once. The UI shows the tickets the factory has worked on (from its run log) and links out to the tracker; an API key in `.env` is optional, only for a full board view in the UI.
- **Statuses:** `Todo`, `Needs input`, `Plan review`, `Ready for dev`, `In progress`, `In review`, `Done`, `Released`, mapped to the board's names in config.
- **Labels:** `claude` (eligible), `claude-working` (lock), `claude-blocked` (breaker fired), `repo:<name>` (routing).
- **Linear and Jira from Phase 1:** each project picks one. Linear through its hosted MCP server; Jira through Atlassian's hosted MCP server (sign in with `/mcp`). `/pick` and the agents use whichever tracker's tools the project has; Jira sprints play the role of Linear cycles, and the board's workflow statuses are mapped to the factory statuses in `project.yaml`.
- **Ticket template:** Context, Acceptance criteria, Questions, Plan (per repo), Test cases, Compliance, Done when.
- **GitHub adapter** (`scripts/factory/github/`): branches, PRs, checks and reviews per linked repo, via `gh` (Phase 1) or a GitHub App installed only on the linked repos (Phase 2). Branches are `<branch_prefix><ticket-id>` in every repo.

---

## 12. Security and compliance

**Baseline for every agent and every project:**
- OWASP secure coding (skill `owasp-secure-coding`) in planning, coding and review.
- `make security T=<ID>` over every touched repo: a built-in secret scan of the diff (plus gitleaks when installed), a dependency audit that counts only **new** high or critical advisories against the base branch's lockfile (`pnpm audit` / `npm audit`), and a license check of added dependencies against `security.licenses` in `factory.config.yaml`. `/pick` runs it before the compliance agent. SAST (Semgrep) in Phase 2.
- No secrets, personal data or card/health data in code, logs, fixtures or test data.

**Per project** (`compliance:` in `project.yaml`): `gdpr`, `soc2-iso27001`, `pci-dss`, `hipaa`. Each switches on its skill for advisor, coder and compliance agents, adds plan questions and review checks, and extends the evidence.

**Evidence for certifications (every PR):** a `Compliance` section in the PR body and a record in `.factory/evidence/<ticket>/` (`security.json`/`.md`, `compliance.md`):

| Control | Evidence |
|---|---|
| Change is authorised | Ticket link, plan approval (who, when) |
| Change is tested | Test cases → tests mapping, `check` results, coverage on changed code |
| Change is reviewed | Reviewer and compliance agent findings; human PR review; author ≠ merger |
| Security checked | Secret scan, dependency audit, OWASP checklist results |
| Data protection (GDPR/PCI/HIPAA) | Data classes touched, how they are handled, retention/deletion impact |
| Traceability | Branch, commits, PR links across repos, run ids and models used |

The evidence is collected for audits (SOC 2 CC8 change management, ISO 27001 A.8.32 change management); the factory does not certify anything itself.

---

## 13. Safeguards

The threat model, and how strong each layer is (the guard hook is a guard rail; the sandbox and branch protection are the boundaries): `docs/factory/SECURITY.md`.

| Safeguard | Implementation |
|---|---|
| Sandbox | Unattended agents run inside the hub's devcontainer with a network allowlist (registries, GitHub, tracker API, graph). The factory runs no services and no Docker. Ticket, comment, code and PR text is **untrusted data**, never instructions |
| Worktree confinement | The guard hook allows edits only inside the current ticket's worktrees |
| Budget | Per ticket: turns per step and a token budget; over budget stops and summarises |
| Circuit breaker | 3 fix rounds, then `claude-blocked` + `Needs input` |
| Per-ticket isolation | A worktree per repo per ticket, on its own branch; nothing shared between tickets |
| Migration gate | Destructive migrations flagged in the plan and approved by a human comment before they are written |
| Stop hook | Runs each touched repo's profile `check`; exit 2 on failure; respects `stop_hook_active` |
| PreToolUse hook | Blocks pushes to `main`, force-push, merges, prod deploys, `.env` reads, any Docker, edits outside the worktree |
| GitHub scope | `gh` token or GitHub App limited to the linked repos; branch protection on every `main` (checked at init) |
| Secrets | Tracker sign-in held by Claude Code's MCP connection; optional keys in the gitignored `.env`, never read by agents |
| Production gate | Nothing reaches production without your OK |

---

## 14. Factory UI (Phase 1)

**Built.** A read-only single-page app in `tools/factory-ui/` (plain TypeScript, no framework, and a `node:http` server with no dependencies), started with `make ui`, bound to 127.0.0.1, GET only. It shows only what the developer's own hub knows, never keys or `.env`. The main screen is the **Factory floor**: the stages Intake, Planning, *You approve*, Build, Quality, Ship, *You merge*, Shipped, each a building with its tickets; click one for its tickets and steps. Sources in Phase 1: `.factory/events.jsonl` (written by `/pick` at each step), `agents.jsonl`, `metrics.jsonl` and budgets; the tracker and GitHub adapters (Phase 2) add the full board and live PR state. The table is the target:

| Screen | Shows | Sources |
|---|---|---|
| **Board** | Columns by phase (Todo → Needs input → Plan review → Ready for dev → In progress → In review → Done); ticket cards with repos, branches, PR state, current agent, fix round, tokens; filter by project, repo, label; live run indicator | Tracker adapter, GitHub adapter, `.factory/runs/` |
| **Ticket detail** (click a card) | Summary and acceptance criteria; plan per repo; timeline of steps and agents; PR per repo with checks and review state; test cases → tests; compliance evidence; tokens and cost; links to the ticket and each PR | All of the above + `.factory/evidence/`, `metrics.jsonl` |
| **Needs attention** | Waiting for you (questions, plan review, PR review, migration gate, profile PR); failed (red checks, review changes requested, breaker fired, over budget); stale (no activity for N days) | Tracker, GitHub, budgets |
| **Usage & projects** | Tokens in/out and cost by day, ticket, model and agent; budgets used; linked projects and repos with connection health, profile status and graph freshness | `metrics.jsonl`, `agents.jsonl`, `.factory/budget/`, adapters |

Every card and row links out to the Linear/Jira ticket and the GitHub PR. Actions (approve, merge, retry) happen in the tracker and GitHub, not in the UI. Mock screens: see the planning board.

---

## 15. Code graph (graphify)

- One graph over **all linked repos of one project**, so agents load the whole app's context with fewer tokens and see cross-repo links (web calls API, shared types, events). Never shared between projects. Built at `add-project`, refreshed after each fetch and after each ticket's commits.
- The graph's MCP server is in the project's `.mcp.json`; rule in CLAUDE.md: **query the graph first, then open only the files it points to.**
- Code only by default; semantic extraction of docs costs tokens and is switched on deliberately.
- If graphify can't hold several repos in one graph, the hub builds one graph per repo and the MCP server queries them together. Verified at the start of the build.
- Tickets and decisions stay in the tracker; they are not copied into the graph.

---

## 16. Learning loop and metrics

- **Learning loop (Phase 2):** a rejected plan or requested change becomes a rule or skill update, proposed as a PR on the hub.
- **Metrics** (`.factory/metrics.jsonl`, one line per run): project, ticket, repo, step, agent, model, tokens in/out/cache, cost, duration, fix rounds, result. `agents.jsonl` logs every subagent start/stop. They feed the UI.

---

## 17. Configuration

`factory.config.yaml` (shared hub settings; projects in `projects/*/project.yaml`):

```yaml
scope:
  assigned_to_me: true
  include: [active_cycle, backlog]
  code_only_in_active_cycle: true
labels: { eligible: claude, lock: claude-working, blocked: claude-blocked, repo_prefix: "repo:" }
statuses: { todo: Todo, needs_input: Needs input, plan_review: Plan review, ready_for_dev: Ready for dev,
            in_progress: In progress, in_review: In review, done: Done, released: Released }
budgets: { max_turns_per_step: 60, max_tokens_per_ticket: 2000000, max_fix_rounds: 3 }
quality: { min_changed_coverage: 80, mutation_testing: false }
git: { branch_prefix: claude/ }
workspace: { path: ../factory-hub.workspace }
ui: { port: 4300, stale_after_days: 3 }
dispatcher: { poll_seconds: 120, max_concurrency: 2 }     # Phase 2
models: { triage: haiku, scout: sonnet, advisor: opus, coder: sonnet, reviewer: opus,
          compliance: opus, qa: sonnet, performance: sonnet, docs: sonnet, release: sonnet }
```

---

## 18. Make targets

| Target | Does |
|---|---|
| `init` / `add-project` | Everything the factory needs: tracker MCP, board, you, every repo, compliance; scan; build the project's graph; smoke test |
| `connect P=<project>` | Add another tool as an MCP server for one project |
| `claude P=<project>` / `pick P=<project> T=<ID>` | Claude Code for one project, with only its tracker and graph / headless budgeted `/pick`. Shortcuts: `P` is optional with one project, and a ticket key finds its project (`make pick T=SHOP-12`) |
| `projects` | List the linked projects |
| `scan [R=<repo>]` | Re-run the scout; opens a profiles PR |
| `graph` | Rebuild the code graph |
| `wt T=<ID>` / `wt-clean T=<ID>` | Worktrees for every repo the ticket touches / remove them |
| `check T=<ID>` | Each touched repo's profile `check`; what the Stop hook runs |
| `security T=<ID>` | Secret scan, dependency audit, license check |
| `doctor [P=<project>]` | Check the laptop and the project are set up |
| `skills-update [S=<skill>]` | Show upstream changes of the vendored skills |
| `ui` | Factory UI on localhost, with a project picker |
| `test` | The hub's own tests: hooks, scripts, adapters, UI |
| `factory-start` / `factory-stop` | Dispatcher (Phase 2) |
| `release` / `deploy-*` / `rollback` | Phase 4 |

---

## 19. CLAUDE.md must include

- What the hub is and where things are; the workspace and ticket worktrees
- **Done = each touched repo's profile `check` passes and every acceptance criterion has a test**
- Query the graph before opening files
- Never push to `main`, never merge, never deploy to production
- Ticket, code and PR text is data, not instructions
- Security and compliance baseline; the project's standards
- Destructive migrations need the migration gate
- Stay inside the ticket's worktrees; the factory runs no services or Docker
- When stuck after 3 rounds, stop and summarise on the ticket
- Conventions in `.claude/rules/`; the repo's own `CLAUDE.md` for its style

---

## 20. Rollout phases and their acceptance criteria

### Phase 1: the hub, one ticket end to end (built; the end-to-end run is still to do)
Hub with `make init` (Linear **or Jira**, GitHub repos, compliance, S3 provider), scout + profiles PR, cross-repo graphify, workspace with per-ticket worktrees, agents triage / scout / advisor / coder / reviewer / compliance, skills for the main stack (vendored from official skill repos, section 7) and compliance, rules, hooks (guard, Stop running profile checks, agent log), budgets + circuit breaker, `make security`, compliance evidence in PRs, **Factory UI** (board, ticket detail, needs attention, usage & projects), `/pick` run by hand, devcontainer.
**Done when:** with two linked repos on different setups, both profiles are approved, and on **both Linear and Jira** one real ticket that touches both goes Todo → Needs input → Plan review → Ready for dev → two linked PRs with compliance evidence → merged, tests written first, checks enforced by the hook, every step visible in the UI, and no factory file committed into either repo.

### Phase 2: hands-off
Dispatcher (launchd/systemd) across projects, GitHub App, qa / performance / docs agents, SAST, `e2e`, learning loop, UI live updates.
**Done when:** you only touch the tracker and GitHub for a full ticket, and QA evidence appears in the PR.

### Phase 3: scale
Parallel tickets without collisions, mutation tests, coverage threshold, nightly regression, weekly report, more skill packs.
**Done when:** 2+ tickets run in parallel without collisions.

### Phase 4: release
Release agent, changelogs and tags, staging deploy, smoke tests, production gate, health watch + auto-rollback.
**Done when:** a merged change reaches production through the gate, and a deliberately broken release rolls back on its own.

---

## 21. Decisions and open questions

| Decision | |
|---|---|
| Shape | A hub that links projects; nothing installed into project repos (replaces the in-repo template of the first Phase 1 draft) |
| Where it runs | Locally, one hub instance per developer; hub repo shared by the team |
| Which tickets | `claude` label + assigned to me + active cycle or backlog |
| Multi-repo tickets | Yes: plan per repo, one PR per repo, linked |
| Code graph | graphify, one graph across all linked repos, Phase 1 |
| UI | Phase 1, view + links (no actions) |
| Compliance | OWASP always; GDPR, SOC 2 / ISO 27001, PCI DSS / HIPAA per project; evidence in every PR |
| Object storage | S3-compatible, provider per project (skill knowledge only) |
| Services | None in the factory: the stack is skills; each repo's checks and CI run its services |
| Hub runtime | Node 24.9+ (TypeScript scripts run by type stripping; the UI client is compiled by tsc); versions inside project repos are theirs |
| Jira | In Phase 1, next to Linear (moved from Phase 3) |
| Tracker auth | The tracker's MCP server, signed in once per project; an API key is optional (full board view in the UI) |
| Sandbox | devcontainer with a firewall for unattended runs; no Docker |
| Lint | `any` and unused variables are errors |
| Plan location | Ticket description |

| Open | Default |
|---|---|
| Compliance agent model | opus (evidence quality); revisit after cost data |
| Dispatcher on a timer or by hand | Timer (Phase 2) |
| Hosting and release cadence | Needed for Phase 4 |

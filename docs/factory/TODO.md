# Factory TODO

Everything below is **not built yet**. Phases follow `SPEC.md` section 20. Search the repo for `TODO(Phase` to find the stubs.

## Phase 1: the hub (being built)
Already built: `make add-project` (tracker, board, every repo with gh checks, compliance, storage, clones), several projects kept apart (`make claude P=`, guard), the P shortcuts (one project; ticket key), agents triage / advisor / coder / reviewer, `/pick` for Linear, hooks (guard, Stop check, agent log), budgets + circuit breaker, laptop-level `make init`, interim stack skills, rules, worktrees for the hub's own tickets, devcontainer.

| Item | Stub / place |
|---|---|
| `make add-project`: scan and smoke test (board, tracker MCP, every repo, repo safety, compliance and cloning are built) | `make add-project` |
| Board check in add-project: the `claude` labels and factory statuses exist (needs the tracker connection) | `make add-project` |
| `scout` agent (sonnet, read-only): repo profiles opened as a PR on the hub (spec 6) | `make scan` |
| Worktrees of linked repos per ticket, one PR per repo, linked; Stop hook runs the profile `check`; wait for each PR's CI | `scripts/worktree/`, `.claude/hooks/stop-check.sh`, `/pick` 4.2 |
| Package agents, skills, commands and hooks as a Claude Code plugin so they load in project worktrees | `.claude/` |
| Code graph: graphify per project across all its repos, with cross-repo contracts (spec 15) | `make graph` |
| Vendored official skills with `skills.lock` and a `skills/local/` overlay; `make skills-update` (spec 7) | `.claude/skills/` (interim) |
| `compliance` agent (opus) and `make security` (secret scan, dependency audit, licenses); evidence in PRs (spec 12) | `make security` |
| Factory UI: the Factory floor, needs attention, usage; project picker (spec 14) | `tools/factory-ui/README.md`, `make ui` |
| `make connect P=` for extra MCP tools per project | `make connect` |
| **Jira** next to Linear: Atlassian MCP connection per project, `/pick` and agents with Jira tools, sprints for cycles, status mapping, SETUP for Jira | `.mcp.json`, `.claude/commands/pick.md`, `.claude/agents/*.md`, SETUP.md |

## Phase 2: hands-off
| Item | Stub / place |
|---|---|
| Dispatcher across projects (no LLM in the loop; locks, worktrees, `claude -p "/pick <ID>"` in the devcontainer); start at login (launchd / systemd) | `scripts/factory/dispatcher/README.md`, `make factory-start` / `factory-stop` |
| Tracker adapter interface + Linear and Jira adapters for the dispatcher and UI | `scripts/factory/tracker/adapter.ts` |
| GitHub App limited to the linked repos | SETUP.md |
| `qa` agent: acceptance tests green in each repo's CI, evidence in the PR | add `.claude/agents/qa.md` |
| `performance` and `docs` agents; diff-based review routing | add `.claude/agents/*.md`; `/pick` |
| SAST; learning loop (rejected plans and requested changes become rules or skill notes, via PR); UI live updates | — |

## Phase 3: scale
| Item | Stub / place |
|---|---|
| Parallel tickets without collisions (`dispatcher.max_concurrency`) | dispatcher |
| Mutation tests and a coverage threshold on changed code, through each repo's profile | `make mutation` |
| Nightly regression: the repos' full suites in their own CI; failures become tickets | dispatcher |
| Metrics + weekly report | `scripts/metrics/README.md` (already written: `metrics.jsonl` with per-model usage, `agents.jsonl`) |
| More skill packs | `.claude/skills/` |

## Phase 4: release
| Item | Stub / place |
|---|---|
| `release` agent: changelog, semver tag, GitHub release | `/release` (`.claude/commands/release.md`), `make release` |
| Staging deploy + migrations, smoke tests | `make deploy-staging` |
| Production gate (human approval) | `make deploy-prod` (denied to agents) |
| Health watch + automatic rollback; failures become tickets | `make rollback` |
| Open: hosting target, release cadence | — |

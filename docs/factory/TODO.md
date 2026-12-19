# Factory TODO: Phases 2–4

> **Being replanned.** The spec was rewritten for the hub design (factory as its own repo, projects linked; see `SPEC.md` section 20). This list still follows the old phase split and will be rewritten when the hub build starts.

Everything below is **not built**. Phase 1 (spec section 18) is. Each item names the stub that marks its place in the repo. Search the repo for `TODO(Phase` to find them all.

## Phase 2: hands-off
| Item | Stub / place |
|---|---|
| **Hub mode** (spec 20): factory as its own repo; `projects:` registry linking boards to repos; `make add-project` | `factory.config.yaml`, spec 20.1 |
| `scout` agent (sonnet, read-only): scans a linked repo into `profiles/<repo>.yaml`, opened as a PR on the hub | add `.claude/agents/scout.md`; spec 20.2 |
| Package agents, skills, commands and hooks as a Claude Code plugin so they load from outside the project repo | `.claude/`; spec 20.3 |
| Run a ticket in a cloned repo: bare clone + worktree per ticket, profile `check` as the Stop-hook gate, one PR per repo for multi-repo tickets | `scripts/worktree/`, `.claude/hooks/stop-check.sh`; spec 20.3 |
| Stack pack: turn the NestJS / Hasura / compose parts into the first pack (profile template + skills + starter) | `apps/`, `hasura/`, `docker-compose.yml`, skills; spec 20.4 |
| Per-ticket compose override for linked repos (offset ports), or `max_concurrency: 1` | spec 20.5 |
| GitHub App limited to linked repos; `add-project` checks branch protection | SETUP.md; spec 20.6 |
| Dispatcher: polls Linear every `dispatcher.poll_seconds` with no LLM, locks, creates worktrees, runs `claude -p "/pick <ID>"` in the devcontainer, records runs in `.factory/runs/` | `scripts/factory/dispatcher/README.md`, `make factory-start` / `factory-stop` |
| Start at login: launchd plist (macOS), systemd user unit (Linux) | `scripts/factory/dispatcher/README.md` |
| Tracker adapter interface (spec 5.1) + Linear adapter for the dispatcher | `scripts/factory/tracker/adapter.ts` |
| `qa` agent (sonnet): acceptance tests on the live stack, evidence in the PR | add `.claude/agents/qa.md`; `make e2e` |
| `security` agent (sonnet): runs when the diff matches `review_routing.security` | add `.claude/agents/security.md`; `make security` |
| `performance` agent (sonnet): runs when the diff matches `review_routing.performance` | add `.claude/agents/performance.md` |
| `docs` agent (sonnet): updates Docusaurus in the same PR | add `.claude/agents/docs.md`; `make docs` |
| Diff-based review routing from `factory.config.yaml` | `/pick` step 4.2.7 |
| graphify (`graphifyy[mcp]`): MCP server in `.mcp.json`, git hook rebuilding the graph, CLAUDE.md "graph first" rule becomes real | `.devcontainer/Dockerfile` (commented), CLAUDE.md |
| Docusaurus site in `/docs` (Getting started, Architecture, API, Runbooks, ADRs, Factory), `make docs` inside `make check` | `docs/README.md`, `make docs` |
| Learning loop: rejected plans / requested changes become rules in CLAUDE.md or a skill, via PR | `/pick` |
| Minimal factory dashboard (work by state, live runs, tokens), spec 14.1 | `tools/factory-dashboard/README.md`, `make dashboard` |
| `.claude/agents/*` model drift check covers new agents | `scripts/factory/budget.test.ts` |

## Phase 3: scale
| Item | Stub / place |
|---|---|
| 2+ tickets in parallel (`dispatcher.max_concurrency`) without collisions | worktree isolation exists (`make wt`); dispatcher concurrency is Phase 2/3 |
| Jira adapter (`tracker: jira`) + Atlassian (Rovo) MCP server, API-token auth (`JIRA_EMAIL`, `JIRA_API_TOKEN`); `make init` already writes the Jira config | `scripts/factory/tracker/adapter.ts`, `.mcp.json` |
| StrykerJS mutation tests on changed files | `make mutation` |
| Coverage threshold on changed code (`quality.min_changed_coverage`) | `make check` |
| Nightly regression via the dispatcher; failures become tickets | dispatcher |
| Metrics + `make factory-report` weekly summary | `scripts/metrics/README.md` (Phase 1 already writes `metrics.jsonl` with per-model usage and `agents.jsonl`) |
| Full factory dashboard: model and agent utilisation, budgets, quality (spec 14.1) | `tools/factory-dashboard/README.md` |
| Playwright (web), Maestro (mobile) when those apps exist | `apps/` |

## Phase 4: release
| Item | Stub / place |
|---|---|
| `release` agent (sonnet): changelog, semver tag, GitHub release | add `.claude/agents/release.md`; `/release` (`.claude/commands/release.md`), `make release` |
| Staging deploy + migrations, QA smoke tests | `make deploy-staging` |
| Production gate (human approval) | `make deploy-prod` (denied to agents) |
| Health watch + automatic rollback; failures become tickets | `make rollback` |
| Open questions: hosting target, release cadence (spec 19) | — |

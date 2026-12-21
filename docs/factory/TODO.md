# Factory TODO

Phase 1 is built and waits for its end-to-end check on a laptop. Phases 2–4 below are **not built yet**; they follow `SPEC.md` section 20. Search the repo for `TODO(Phase` to find the stubs.

## Phase 1: the hub (built; to verify on a laptop)
Built: `make init`, `make add-project` (tracker, board, every repo with gh checks, compliance, storage, clones), several projects kept apart (`make claude P=`, guard), the P shortcuts (one project; ticket key), Linear and Jira in `/pick` and the agents, agents triage / advisor / coder / reviewer / scout / compliance, `make scan` (repo profiles as a hub PR), ticket worktrees in the linked repos with one PR per repo, profile checks in the Stop hook, `make graph` (graphify across a project's repos, served over MCP), vendored official skills (`vendor.lock.json`, `make skills-update`) plus our Hasura, migration and compliance skills, `make security`, the Factory UI (`make ui`), `make connect`, `make doctor`, budgets + circuit breaker, devcontainer.

**Done when** (spec section 20): one real ticket goes from Todo to merged PRs on a real Linear board and on a real Jira board. Not verified yet; these could not be run where the hub was built:

| To verify | How |
|---|---|
| Tracker MCP tool names (Linear's and Atlassian's) match `.claude/settings.json` and the agents | `make claude`, then `/mcp` lists the tools |
| A real Claude Code session with `--mcp-config`, `--strict-mcp-config`, `--add-dir` | `make claude P=<project>` |
| The `graph` MCP server inside Claude Code | in a project session, ask an agent to query the graph |
| The devcontainer image build | open the repo in the devcontainer |
| A ticket end to end, on Linear and on Jira | `make doctor P=`, then `/pick <ID>` |

Dropped from Phase 1: packaging the factory as a Claude Code plugin. Sessions start in the hub (`make claude`) and reach the project's worktrees through `--add-dir`, so the agents, skills and hooks already load from the hub.

## Phase 2: hands-off
First: decide the dispatcher's runtime (`docs/adr/0009-dispatcher-runtime.md`, proposed: NestJS).

| Item | Stub / place |
|---|---|
| Dispatcher across projects (no LLM in the loop; locks, worktrees, `claude -p "/pick <ID>"` in the devcontainer); start at login (launchd / systemd) | `scripts/factory/dispatcher/README.md`, `make factory-start` / `factory-stop` |
| Tracker adapter interface + Linear and Jira adapters for the dispatcher and UI | `scripts/factory/tracker/adapter.ts` |
| GitHub App limited to the linked repos | SETUP.md |
| `qa` agent: acceptance tests green in each repo's CI, evidence in the PR | add `.claude/agents/qa.md` |
| `performance` and `docs` agents; diff-based review routing | add `.claude/agents/*.md`; `/pick` |
| Board check in `add-project` and `doctor`: the `claude` labels and factory statuses exist (needs the tracker adapter) | `scripts/factory/doctor.ts` |
| Cross-repo contract edges in the graph (GraphQL schema and generated clients, OpenAPI) | `scripts/factory/graph.ts` |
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

# Factory TODO

Phase 1 is built and waits for its end-to-end check on a laptop. Phase 2 has started; the rest of Phases 2–4 below is **not built yet**; they follow `SPEC.md` section 20. Search the repo for `TODO(Phase` to find the stubs.

## Phase 1: a factory per project (built; to verify on a laptop)
Built: one factory per project (docs/adr/0010): `make init` (tracker, board, every repo with gh checks, clones into `workspace/`), settings in the Factory UI (docs/adr/0016), starting a ticket's next step there and its list of related tickets (docs/adr/0018), `make add-repo`, `make factory-update` (template updates as a reviewed PR), the questions chat in the Factory UI with one summary posted on the ticket (docs/adr/0011), the workflow as a program with checkpoints (`make pick`, docs/adr/0013), Linear and Jira through their APIs, the SQLite store and board sync (0014), agents advisor / coder / reviewer / scout / compliance, `make scan` (repo profiles as a PR on the factory), ticket worktrees in the linked repos with one PR per repo, profile checks before every PR, `make graph` (graphify across a project's repos, kept current, with calls between repos and context packs: 0015), vendored official skills (`vendor.lock.json`, `make skills-update`) plus our Hasura, migration and compliance skills, `make security`, the Factory UI (`make ui`), `make connect`, `make doctor`, budgets + circuit breaker, devcontainer.

**Done when** (spec section 20): one real ticket goes from Todo to merged PRs on a real Linear board and on a real Jira board. Not verified yet; these could not be run where the factory was built:

| To verify | How |
|---|---|
| The Linear and Jira clients against the real APIs (tested here against a fake server; Linear's queries were checked against its published schema) | `make init` or `make doctor`, then a ticket |
| Agent runs with the real CLI: `--agent`, `--json-schema`, `--session-id` / `--resume`, `--strict-mcp-config` | `make pick` |
| The `graph` MCP server inside Claude Code | in `make claude`, ask an agent to query the graph |
| Starting and stopping a ticket from the Factory UI, on macOS | the button next to a ticket in `make ui` |
| Parents, sub-tickets and blockers from a real board | the ticket list in `make ui` |
| The questions chat against a real ticket | a ticket with open questions, then `make ui` |
| The devcontainer image build | open the repo in the devcontainer |
| A ticket end to end, on Linear and on Jira | `make doctor`, then `make pick T=<ID>` |
| Token use: the `tokens per step` table before and after a change of prompts or models, on the same kind of ticket | `make ui` |
| `make factory-update` from a factory made with "Use this template" | after the template's next change |

Dropped from Phase 1: packaging the factory as a Claude Code plugin. Sessions start in the factory (`make claude`), whose `workspace/` holds the worktrees, so the agents, skills and hooks already load from it.

## Phase 2: hands-off
Built: autopilot, a switch in the Factory UI that plans new tickets and builds approved plans (docs/adr/0019). To verify: an evening with it on, on a real board.

| Item | Stub / place |
|---|---|
| Autopilot also works on changes requested in a PR | `tools/factory-ui/server/autopilot.ts`; the sync has to copy the review decision |
| GitHub App limited to the linked repos | SETUP.md |
| `qa` agent: acceptance tests green in each repo's CI, evidence in the PR | add `.claude/agents/qa.md` |
| `performance` and `docs` agents; diff-based review routing | add `.claude/agents/*.md`; `scripts/factory/workflow.ts` |
| OpenAPI documents and generated clients as another source of links between repos | `scripts/factory/contracts.ts` |
| SAST; learning loop (rejected plans and requested changes become rules or skill notes, via PR); UI live updates | — |

## Phase 3: scale
| Item | Stub / place |
|---|---|
| Parallel tickets without collisions | `tools/factory-ui/server/runs.ts`, `autopilot.ts` |
| Mutation tests and a coverage threshold on changed code, through each repo's profile | `make mutation` |
| Nightly regression: the repos' full suites in their own CI; failures become tickets | autopilot |
| Metrics + weekly report | `scripts/metrics/README.md` (already recorded: the `runs` table) |
| More skill packs | `.claude/skills/` |

## Phase 4: release
| Item | Stub / place |
|---|---|
| `release` agent: changelog, semver tag, GitHub release | `/release` (`.claude/commands/release.md`), `make release` |
| Staging deploy + migrations, smoke tests | `make deploy-staging` |
| Production gate (human approval) | `make deploy-prod` (denied to agents) |
| Health watch + automatic rollback; failures become tickets | `make rollback` |
| Open: hosting target, release cadence | — |

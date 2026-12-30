# The factory's single entry point (spec section 18).
#
# One factory serves one project (docs/adr/0010): clone the template, run make init,
# and the factory is linked to one Linear or Jira board and all the project's GitHub
# repos. It is a Claude Code setup: agents, skills, rules, hooks and a few scripts.
# It runs no services. Each linked repo keeps its own checks and CI.

SHELL := bash
.SHELLFLAGS := -eu -o pipefail -c
.DEFAULT_GOAL := help
MAKEFLAGS += --no-print-directory
DEPS := node_modules/.factory-installed

.PHONY: help init reset init-clone add-repo project install lint typecheck test check \
  wt wt-clean claude pick skills-update budget budget-reset factory-update \
  scan graph sync security ui ui-build connect doctor factory-start factory-stop mutation release deploy-staging deploy-prod rollback

help: ## List targets
	@grep -hE '^[a-zA-Z_-]+:.*?## ' $(MAKEFILE_LIST) | awk 'BEGIN{FS=":.*?## "}{printf "  \033[36m%-16s\033[0m %s\n", $$1, $$2}'

# ---- Setup -----------------------------------------------------------------------
init: $(DEPS) ## Set up this factory: tools, tracker + board, every GitHub repo (ARGS="--answers f.json")
	@node scripts/factory/init.ts $(ARGS)

reset: $(DEPS) ## Start over: delete this factory's project, clones and history, then make init again (asks first; KEY=1 also the tracker key)
	@node scripts/factory/reset.ts $(if $(KEY),--key) $(if $(FORCE),--force) $(if $(YES),--yes)

init-clone: $(DEPS) ## Clone the project's repos into workspace/ (again)
	@node scripts/factory/init.ts clone

add-repo: $(DEPS) ## Link one more GitHub repo: make add-repo REPO=owner/name ROLE=api|web|mobile|database|docs|infra|lib|other
	@test -n "$(REPO)" || { echo "usage: make add-repo REPO=owner/name ROLE=api"; exit 2; }
	@node scripts/factory/init.ts add-repo --repo "$(REPO)" --role "$(or $(ROLE),api)"

project: $(DEPS) ## Show this factory's project: board and repos
	@node scripts/factory/project.ts show

install: ## Install the factory's packages now (every command does it when they are missing or out of date)
	@$(MAKE) --always-make $(DEPS)

# Written after a successful install, so a fresh clone or a changed lockfile installs once.
# Output goes to stderr: some targets' stdout is read by other programs.
$(DEPS): package.json pnpm-lock.yaml
	@scripts/check/node-version.sh
	@command -v pnpm >/dev/null || { echo "error: pnpm not found. Run: corepack enable (it comes with Node 24), then try again." >&2; exit 1; }
	@echo "Installing the factory's packages (pnpm install)..." >&2
	@pnpm install --frozen-lockfile >&2
	@touch $@

factory-update: $(DEPS) ## Merge the template's latest changes into this factory, then make check (TEMPLATE=<git url> the first time)
	@node scripts/factory/update.ts $(if $(TEMPLATE),--template "$(TEMPLATE)") $(ARGS)

# ---- Checks (the factory's own code: hooks, scripts, UI) -------------------------
lint: $(DEPS) ## Lint the factory's TypeScript
	@scripts/check/node-version.sh
	pnpm exec eslint .

typecheck: $(DEPS) ## Type check the factory's TypeScript
	@scripts/check/node-version.sh
	pnpm exec tsc -p tsconfig.json
	pnpm exec tsc -p tools/factory-ui/tsconfig.json

test: $(DEPS) ## Self-tests: hooks, factory scripts, UI server (incl. vendored skills unchanged)
	@scripts/check/node-version.sh
	node --test --test-reporter=dot .claude/hooks/hooks.test.ts scripts/factory/*.test.ts scripts/factory/tracker/*.test.ts tools/factory-ui/server/*.test.ts

check: $(DEPS) ## The factory's own checks: lint, typecheck, test. With T=<ID>: that ticket's repo checks (from the profiles)
ifneq ($(T),)
	@node scripts/factory/workspace.ts check "$(T)"
else
	@echo "== check 1/3: lint =="
	$(MAKE) lint
	@echo "== check 2/3: types =="
	$(MAKE) typecheck
	@echo "== check 3/3: tests (one dot each) =="
	$(MAKE) test
	@echo "== check passed =="
endif

# ---- Ticket worktrees ------------------------------------------------------------
# One worktree per repo the ticket touches, in workspace/.worktrees/<ID>/<repo>.
# Before make init (working on the template itself): a worktree of this repo.
wt: $(DEPS) ## Ticket worktrees: make wt T=<ID> [R=repo,repo] (default: every repo)
	@test -n "$(T)" || { echo "usage: make wt T=<TICKET-ID> [R=repo,repo]"; exit 2; }
	@if [ -f project.yaml ]; then node scripts/factory/workspace.ts wt "$(T)" "$(R)"; else scripts/worktree/create.sh "$(T)"; fi

wt-clean: $(DEPS) ## Remove a ticket's worktrees (branches kept): make wt-clean T=<ID> [FORCE=1]
	@test -n "$(T)" || { echo "usage: make wt-clean T=<TICKET-ID> [FORCE=1]"; exit 2; }
	@if [ -f project.yaml ]; then node scripts/factory/workspace.ts wt-clean "$(T)" $(if $(FORCE),--force); else scripts/worktree/clean.sh "$(T)"; fi

# ---- Working ---------------------------------------------------------------------
claude: $(DEPS) ## Start Claude Code in this factory, with its code graph and tools: make claude [T=<ID>]
	@scripts/factory/claude.sh "$(T)"

pick: $(DEPS) ## Take a ticket through its next step: make pick [T=<ID>] (default: the next eligible one)
	@node scripts/factory/workflow.ts "$(T)"

scan: $(DEPS) ## Scout the repos and open their profiles as a PR on this factory; only repos with new commits (R=repo,repo; ARGS=--all reads them anyway)
	@node scripts/factory/scan.ts $(ARGS) "$(R)"

graph: $(DEPS) ## Update the code graph across all the project's repos (graphify; ARGS=--all rebuilds it)
	@node scripts/factory/graph.ts build $(ARGS)

sync: $(DEPS) ## Copy the board and PR status for the Factory UI now (make ui does it every minute)
	@node scripts/factory/sync.ts

security: $(DEPS) ## Secret scan, new dependency advisories, licenses of new deps: make security T=<ID>
	@test -n "$(T)" || { echo "usage: make security T=<TICKET-ID>"; exit 2; }
	@node scripts/factory/security.ts "$(T)"

ui-build: $(DEPS) ## Compile the Factory UI client to .factory/ui/app.js
	@scripts/check/node-version.sh
	@echo "Compiling the Factory UI..."
	@pnpm exec tsc -p tools/factory-ui/tsconfig.json --noEmit false --outDir .factory/ui

ui: ui-build ## The Factory UI on http://localhost:<ui.port>: the floor, what needs you, the question chat
	@node tools/factory-ui/server/server.ts

connect: $(DEPS) ## Add a tool as an MCP server: make connect NAME=<name> URL=<https://...>
	@test -n "$(NAME)" -a -n "$(URL)" || { echo "usage: make connect NAME=<name> URL=<https://...>"; exit 2; }
	@node scripts/factory/connect.ts "$(NAME)" "$(URL)"

doctor: $(DEPS) ## Smoke test: tools, gh login, the tracker key and board, the project's repos, profiles, graph
	@node scripts/factory/doctor.ts

skills-update: $(DEPS) ## Compare the vendored skills with upstream (ARGS="--apply" to take changes; then review the PR)
	@node scripts/factory/skills.ts update $(S) $(ARGS)

budget: $(DEPS) ## Show budget / circuit breaker state (T=<ID> for one ticket)
	@node scripts/factory/budget.ts status $(T)

budget-reset: $(DEPS) ## Human only: reset a ticket's breaker after unblocking it: make budget-reset T=<ID>
	@test -n "$(T)" || { echo "usage: make budget-reset T=<TICKET-ID>"; exit 2; }
	node scripts/factory/budget.ts reset "$(T)"

# ---- Later phases (stubs) ----------------------------------------------------------
define todo
	@echo "TODO($(1)): '$@' is not built yet. See docs/factory/SPEC.md sections 18 and 20."; exit 1
endef

factory-start: ## [Phase 2] Start the dispatcher
	$(call todo,Phase 2)
factory-stop: ## [Phase 2] Stop the dispatcher
	$(call todo,Phase 2)
mutation: ## [Phase 3] Mutation tests on changed files
	$(call todo,Phase 3)
release: ## [Phase 4] Changelog, version tag, GitHub release
	$(call todo,Phase 4)
deploy-staging: ## [Phase 4] Deploy to staging
	$(call todo,Phase 4)
deploy-prod: ## [Phase 4] Deploy to production (human gate)
	$(call todo,Phase 4)
rollback: ## [Phase 4] Roll back to the previous release
	$(call todo,Phase 4)

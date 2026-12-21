# The factory hub's single entry point (spec section 18).
#
# The hub is a Claude Code setup: agents, skills, rules, hooks and a few scripts.
# It runs no services. Each linked project repo keeps its own checks and CI.

SHELL := bash
.SHELLFLAGS := -eu -o pipefail -c
.DEFAULT_GOAL := help
MAKEFLAGS += --no-print-directory

.PHONY: help init add-project projects install lint typecheck test check \
  wt wt-clean claude pick skills-update budget budget-reset \
  scan graph security ui ui-build connect doctor factory-start factory-stop mutation release deploy-staging deploy-prod rollback

help: ## List targets
	@grep -hE '^[a-zA-Z_-]+:.*?## ' $(MAKEFILE_LIST) | awk 'BEGIN{FS=":.*?## "}{printf "  \033[36m%-16s\033[0m %s\n", $$1, $$2}'

init: ## Set up the factory on this laptop (ARGS="--defaults" to skip questions)
	@node scripts/factory/init.ts $(ARGS)

install: ## Install the hub's dev dependencies (pnpm, frozen lockfile)
	pnpm install --frozen-lockfile

# ---- Checks (the hub's own code: hooks and factory scripts) ------------------
lint: ## Lint the hub's TypeScript
	@scripts/check/node-version.sh
	pnpm exec eslint .

typecheck: ## Type check the hub's TypeScript
	@scripts/check/node-version.sh
	pnpm exec tsc -p tsconfig.json
	pnpm exec tsc -p tools/factory-ui/tsconfig.json

test: ## Self-tests: hooks and factory scripts (incl. vendored skills unchanged)
	@scripts/check/node-version.sh
	node --test --test-reporter=dot .claude/hooks/hooks.test.ts scripts/factory/*.test.ts scripts/factory/tracker/*.test.ts tools/factory-ui/server/*.test.ts

check: ## Hub: lint, typecheck, test. With T=<ID>: that ticket's repo checks (from the profiles)
ifneq ($(T),)
	@p="$$($(RESOLVE) --ticket "$(T)")"; node scripts/factory/workspace.ts check "$$p" "$(T)"
else
	@echo "== check =="
	$(MAKE) lint
	$(MAKE) typecheck
	$(MAKE) test
	@echo "== check passed =="
endif

# ---- Ticket worktrees ------------------------------------------------------------
# In a project: one worktree per repo the ticket touches, in the project's workspace.
# With no project linked: a worktree of this hub repo (tickets on the hub itself).
RESOLVE = node scripts/factory/projects.ts resolve $(if $(P),--project "$(P)")

wt: ## Ticket worktrees: make wt T=<ID> [P=<project>] [R=repo,repo] (default: every repo)
	@test -n "$(T)" || { echo "usage: make wt T=<TICKET-ID> [P=<project>] [R=repo,repo]"; exit 2; }
	@p="$$($(RESOLVE) --ticket "$(T)" --allow-none)"; \
	if [ -n "$$p" ]; then node scripts/factory/workspace.ts wt "$$p" "$(T)" "$(R)"; else scripts/worktree/create.sh "$(T)"; fi

wt-clean: ## Remove a ticket's worktrees (branches kept): make wt-clean T=<ID> [P=<project>] [FORCE=1]
	@test -n "$(T)" || { echo "usage: make wt-clean T=<TICKET-ID> [P=<project>] [FORCE=1]"; exit 2; }
	@p="$$($(RESOLVE) --ticket "$(T)" --allow-none)"; \
	if [ -n "$$p" ]; then node scripts/factory/workspace.ts wt-clean "$$p" "$(T)" $(if $(FORCE),--force); else scripts/worktree/clean.sh "$(T)"; fi

# ---- Factory -------------------------------------------------------------------
add-project: ## Link a project: tracker + board, every GitHub repo, compliance (ARGS="--answers f.json")
	@node scripts/factory/add-project.ts $(ARGS)

projects: ## List the linked projects
	@node scripts/factory/projects.ts list

claude: ## Start Claude Code for one project: make claude [P=<project>] (P optional with one project)
	@scripts/factory/claude.sh "$(P)" "$(T)"

pick: ## Run /pick headless with budgets: make pick T=<TICKET-ID> [P=<project>] (P found from the key)
	@test -n "$(T)" || { echo "usage: make pick T=<TICKET-ID> [P=<project>]"; exit 2; }
	scripts/factory/pick.sh "$(T)" "$(P)"

skills-update: ## Compare the vendored skills with upstream (ARGS="--apply" to take changes; then review the PR)
	@node scripts/factory/skills.ts update $(S) $(ARGS)

budget: ## Show budget / circuit breaker state (T=<ID> for one ticket)
	@node scripts/factory/budget.ts status $(T)

budget-reset: ## Human only: reset a ticket's breaker after unblocking it: make budget-reset T=<ID>
	@test -n "$(T)" || { echo "usage: make budget-reset T=<TICKET-ID>"; exit 2; }
	node scripts/factory/budget.ts reset "$(T)"

# ---- Being built (Phase 1 hub) and later phases (stubs) ----------------------
define todo
	@echo "TODO($(1)): '$@' is not built yet. See docs/factory/SPEC.md sections 18 and 20."; exit 1
endef

scan: ## Scout the project's repos and open the profiles as a hub PR: make scan [P=<project>] [R=repo,repo]
	@scripts/factory/scan.sh "$(P)" "$(R)"
graph: ## Build the project's code graph across all its repos (graphify): make graph [P=<project>]
	@p="$$($(RESOLVE))"; node scripts/factory/graph.ts build "$$p"
security: ## Secret scan, new dependency advisories, licenses of new deps: make security T=<ID> [P=<project>]
	@test -n "$(T)" || { echo "usage: make security T=<TICKET-ID> [P=<project>]"; exit 2; }
	@p="$$($(RESOLVE) --ticket "$(T)")"; node scripts/factory/security.ts "$$p" "$(T)"
ui-build: ## Compile the Factory UI client to .factory/ui/app.js
	@scripts/check/node-version.sh
	@pnpm exec tsc -p tools/factory-ui/tsconfig.json --noEmit false --outDir .factory/ui

ui: ui-build ## The Factory UI on http://localhost:<ui.port> (read-only): make ui
	@node tools/factory-ui/server/server.ts
connect: ## Add a tool to one project as an MCP server: make connect P=<project> NAME=<name> URL=<https://...>
	@test -n "$(NAME)" -a -n "$(URL)" || { echo "usage: make connect P=<project> NAME=<name> URL=<https://...>"; exit 2; }
	@p="$$($(RESOLVE))"; node scripts/factory/connect.ts "$$p" "$(NAME)" "$(URL)"
doctor: ## Smoke test: tools, gh login, projects, repos, profiles, graph: make doctor [P=<project>]
	@node scripts/factory/doctor.ts "$(P)"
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

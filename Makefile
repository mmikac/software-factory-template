# Single entry point for every check (spec section 16).
#
# Per-worktree isolation: `make wt T=<ID>` writes .factory/worktree.env into the
# new worktree (COMPOSE_PROJECT_NAME + PORT_OFFSET). Every target here reads it,
# so `make up`, `make test-int` etc. only ever touch that worktree's services.
#
# Scope: lint/typecheck/test/test-int run on `nx affected` (vs NX_BASE).
# Pass ALL=1 to run everything instead.

SHELL := bash
.SHELLFLAGS := -eu -o pipefail -c
.DEFAULT_GOAL := help
MAKEFLAGS += --no-print-directory

# ---- Environment -----------------------------------------------------------
include .env.test
-include .factory/worktree.env

REPO_SLUG := $(shell bash -c 'source scripts/worktree/lib.sh && repo_slug')
WT_ID ?= main
COMPOSE_PROJECT_NAME ?= $(REPO_SLUG)
PORT_OFFSET ?= 0
SERVICES_HOST ?= localhost

POSTGRES_PORT   := $(shell echo $$((5432 + $(PORT_OFFSET))))
VALKEY_PORT     := $(shell echo $$((6379 + $(PORT_OFFSET))))
HASURA_PORT     := $(shell echo $$((8080 + $(PORT_OFFSET))))
OPENSEARCH_PORT := $(shell echo $$((9200 + $(PORT_OFFSET))))
API_PORT        := $(shell echo $$((3000 + $(PORT_OFFSET))))
GRAPH_DB_BOLT_PORT := $(shell echo $$((7687 + $(PORT_OFFSET))))
GRAPH_DB_HTTP_PORT := $(shell echo $$((7474 + $(PORT_OFFSET))))

DATABASE_URL   := postgres://$(POSTGRES_USER):$(POSTGRES_PASSWORD)@$(SERVICES_HOST):$(POSTGRES_PORT)/$(POSTGRES_DB)
VALKEY_URL     := redis://$(SERVICES_HOST):$(VALKEY_PORT)
HASURA_URL     := http://$(SERVICES_HOST):$(HASURA_PORT)
OPENSEARCH_URL := http://$(SERVICES_HOST):$(OPENSEARCH_PORT)

# Base for `nx affected`: where this branch left main.
NX_BASE ?= $(shell git merge-base HEAD origin/main 2>/dev/null || git merge-base HEAD main 2>/dev/null || echo HEAD)

export WT_ID COMPOSE_PROJECT_NAME PORT_OFFSET SERVICES_HOST \
  POSTGRES_USER POSTGRES_PASSWORD POSTGRES_DB HASURA_ADMIN_SECRET GRAPH_DB_PASSWORD \
  POSTGRES_PORT VALKEY_PORT HASURA_PORT OPENSEARCH_PORT API_PORT GRAPH_DB_BOLT_PORT GRAPH_DB_HTTP_PORT \
  DATABASE_URL VALKEY_URL HASURA_URL OPENSEARCH_URL NX_BASE
export NX_NO_CLOUD := true
export NX_TUI := false
export NX_SKIP_NX_CACHE_WARNING := true

ifdef ALL
NX_RUN = pnpm exec nx run-many --output-style=static
else
NX_RUN = pnpm exec nx affected --base=$(NX_BASE) --output-style=static
endif

COMPOSE := docker compose

.PHONY: help init install env up services down nuke ps logs \
  test test-int test-hooks lint typecheck hasura-check hasura hasura-seed check \
  wt wt-clean claude pick budget budget-reset \
  e2e security docs factory-start factory-stop dashboard mutation release deploy-staging deploy-prod rollback

help: ## List targets
	@grep -hE '^[a-zA-Z_-]+:.*?## ' $(MAKEFILE_LIST) | awk 'BEGIN{FS=":.*?## "}{printf "  \033[36m%-16s\033[0m %s\n", $$1, $$2}'

init: ## Configure the factory for a project (tracker, graph DB, budgets, ...); ARGS="--defaults" to skip questions
	@node scripts/factory/init.ts $(ARGS)

install: ## Install dependencies (pnpm, frozen lockfile)
	pnpm install --frozen-lockfile

env: ## Print this worktree's service URLs and ports
	@echo "WT_ID=$(WT_ID)"
	@echo "COMPOSE_PROJECT_NAME=$(COMPOSE_PROJECT_NAME)"
	@echo "PORT_OFFSET=$(PORT_OFFSET)"
	@echo "DATABASE_URL=$(DATABASE_URL)"
	@echo "VALKEY_URL=$(VALKEY_URL)"
	@echo "HASURA_URL=$(HASURA_URL)"
	@echo "OPENSEARCH_URL=$(OPENSEARCH_URL)"
	@echo "API_PORT=$(API_PORT)"
	@echo "NX_BASE=$(NX_BASE)"

# ---- Local services (this worktree's compose project only) -----------------
# Hard sandbox: inside the devcontainer (DEVCONTAINER=true) there is no Docker.
# Services are started on the host with `make up`; checks only verify they answer.
ifeq ($(DEVCONTAINER),true)
define host_only
	@echo "'make $@' runs on the host, not in the sandbox: cd \"$(CURDIR)\" && make $@"; exit 1
endef
up down nuke ps logs:
	$(host_only)

services:
	@scripts/check/services-ready.sh
else
up: ## Start local services and wait until healthy (host only)
	@command -v docker >/dev/null || { echo "docker not found: install Docker (Desktop) on this machine"; exit 1; }
	$(COMPOSE) up -d --wait

# Quiet variant used by checks: only prints when something goes wrong.
services:
	@command -v docker >/dev/null || { echo "docker not found: integration checks need Docker"; exit 1; }
	@out="$$($(COMPOSE) up -d --wait --quiet-pull 2>&1)" || { echo "$$out"; echo "services failed to start (make logs)"; exit 1; }

down: ## Stop local services, keep data (host only)
	$(COMPOSE) down --remove-orphans

nuke: ## Stop local services and delete their volumes (host only)
	$(COMPOSE) down -v --remove-orphans

ps: ## Show local services (host only)
	$(COMPOSE) ps

logs: ## Tail service logs, S=<service> for one (host only)
	$(COMPOSE) logs -f --tail=100 $(S)
endif

# ---- Checks ----------------------------------------------------------------
lint: ## Lint (nx affected)
	@scripts/check/node-version.sh
	$(NX_RUN) -t lint

typecheck: ## Type check (nx affected)
	@scripts/check/node-version.sh
	$(NX_RUN) -t typecheck

test: ## Unit tests (nx affected)
	@scripts/check/node-version.sh
	$(NX_RUN) -t test

test-int: ## Integration tests against this worktree's services (nx affected); starts services if needed
	@if [ -z "$(ALL)" ] && [ -z "$$(pnpm exec nx show projects --affected --base=$(NX_BASE) --withTarget=test-int 2>/dev/null)" ]; then \
	  echo "test-int: no affected projects with integration tests, skipped"; \
	else \
	  scripts/check/node-version.sh && $(MAKE) services && $(NX_RUN) -t test-int; \
	fi

hasura-check: ## Hasura migrations apply cleanly, metadata consistent, nothing pending
	@if [ -n "$(ALL)" ] || [ -n "$$( { git diff --name-only $(NX_BASE) -- hasura/; git ls-files --others --exclude-standard -- hasura/; } 2>/dev/null)" ]; then \
	  $(MAKE) services && scripts/check/hasura-check.sh; \
	else \
	  echo "hasura-check: no changes under hasura/ since $(NX_BASE), skipped (ALL=1 to force)"; \
	fi

# Hasura CLI: a local `hasura` binary if installed (the devcontainer has one),
# otherwise the one inside this worktree's hasura container.
ifneq ($(shell command -v hasura 2>/dev/null),)
HASURA_CLI = hasura --project hasura --endpoint $(HASURA_URL) --admin-secret $(HASURA_ADMIN_SECRET) --skip-update-check
else
HASURA_CLI = $(COMPOSE) exec -T hasura hasura-cli --project /hasura-project --endpoint http://localhost:8080 \
  --admin-secret $(HASURA_ADMIN_SECRET) --skip-update-check
endif
export HASURA_CLI
export HASURA_GRAPHQL_ENABLE_TELEMETRY := false

hasura: ## Hasura CLI against this worktree: make hasura ARGS="migrate status --database-name default"
	$(HASURA_CLI) $(ARGS)

hasura-seed: ## Apply hasura/seeds to this worktree's database (dev only)
	$(HASURA_CLI) seed apply --database-name default

test-hooks: ## Type-check + self-test the Claude Code hooks (guard, Stop hook) and factory helpers
	@pnpm exec tsc -p tsconfig.scripts.json
	@node --test --test-reporter=dot .claude/hooks/hooks.test.ts scripts/factory/budget.test.ts scripts/factory/init.test.ts

check: ## Everything that applies to the change. The Stop hook runs this.
	@echo "== check (base $(NX_BASE)$(if $(ALL), ALL,)) =="
	@scripts/check/node-version.sh
	$(MAKE) test-hooks
	$(MAKE) lint
	$(MAKE) typecheck
	$(MAKE) test
	$(MAKE) test-int
	$(MAKE) hasura-check
	@# Phase 2 adds: docs, security (when routed). Phase 3 adds: coverage threshold, mutation.
	@echo "== check passed =="

# ---- Worktrees ---------------------------------------------------------------
wt: ## Create a worktree with its own env: make wt T=<TICKET-ID>
	@test -n "$(T)" || { echo "usage: make wt T=<TICKET-ID>"; exit 2; }
	scripts/worktree/create.sh "$(T)"

wt-clean: ## Remove a worktree and its services: make wt-clean T=<TICKET-ID> [FORCE=1]
	@test -n "$(T)" || { echo "usage: make wt-clean T=<TICKET-ID>"; exit 2; }
	scripts/worktree/clean.sh "$(T)"

# ---- Factory -------------------------------------------------------------------
claude: ## Start Claude Code here with the tracker keys from .env (LINEAR_API_KEY)
	scripts/factory/with-env.sh claude

pick: ## Run /pick headless with budgets: make pick T=<TICKET-ID>
	@test -n "$(T)" || { echo "usage: make pick T=<TICKET-ID>"; exit 2; }
	scripts/factory/pick.sh "$(T)"

budget: ## Show budget / circuit breaker state (T=<ID> for one ticket)
	@node scripts/factory/budget.ts status $(T)

budget-reset: ## Human only: reset a ticket's breaker after unblocking it: make budget-reset T=<ID>
	@test -n "$(T)" || { echo "usage: make budget-reset T=<TICKET-ID>"; exit 2; }
	node scripts/factory/budget.ts reset "$(T)"

# ---- Later phases (stubs) --------------------------------------------------
define todo
	@echo "TODO($(1)): '$@' is not built yet. See docs/factory/SPEC.md section 18."; exit 1
endef

e2e: ## [Phase 2] Acceptance tests against the running stack
	$(call todo,Phase 2)
security: ## [Phase 2] Dependency audit + static checks
	$(call todo,Phase 2)
docs: ## [Phase 2] Build Docusaurus
	$(call todo,Phase 2)
factory-start: ## [Phase 2] Start the dispatcher
	$(call todo,Phase 2)
factory-stop: ## [Phase 2] Stop the dispatcher
	$(call todo,Phase 2)
dashboard: ## [Phase 2 minimal, Phase 3 full] Factory dashboard on localhost
	$(call todo,Phase 2)
mutation: ## [Phase 3] StrykerJS on changed files
	$(call todo,Phase 3)
release: ## [Phase 4] Changelog, version tag, GitHub release
	$(call todo,Phase 4)
deploy-staging: ## [Phase 4] Deploy to staging
	$(call todo,Phase 4)
deploy-prod: ## [Phase 4] Deploy to production (human gate)
	$(call todo,Phase 4)
rollback: ## [Phase 4] Roll back to the previous release
	$(call todo,Phase 4)

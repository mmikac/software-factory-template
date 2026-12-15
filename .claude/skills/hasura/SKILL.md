---
name: hasura
description: Hasura GraphQL Engine in this repo - metadata layout in hasura/metadata, migrations in hasura/migrations, seeds, permissions, actions and event triggers, and how `make hasura-check` verifies consistency. Use when changing the database schema, GraphQL exposure, permissions, actions or event triggers.
---

# Hasura

Hasura v2 (`cli-migrations-v3` image) runs in each worktree's compose project. On start it applies `hasura/migrations` and `hasura/metadata`. Config: `hasura/config.yaml`.

## Layout
```
hasura/
  config.yaml
  metadata/
    databases/databases.yaml               # source "default" -> HASURA_GRAPHQL_DATABASE_URL
    databases/default/tables/tables.yaml   # one "!include" line per table
    databases/default/tables/<schema>_<table>.yaml
    actions.yaml, actions.graphql, cron_triggers.yaml, ...
  migrations/default/<unix-ms>_<snake_name>/{up.sql,down.sql}
  seeds/default/<unix-ms>_<name>.sql       # dev data only, never required by tests
```

## Tracking a table
1. Migration creates the table (see the `postgres-migrations` skill).
2. Add `metadata/databases/default/tables/public_<table>.yaml` with `table: {schema, name}` and permissions.
3. Add `- "!include public_<table>.yaml"` to `tables.yaml`.
4. `make hasura-check` (applies migrations + metadata, fails on inconsistency or pending migrations).

## Permissions
- Default deny: a role sees nothing unless a permission exists. The unauthorized role is `anonymous`.
- Always set `filter` to scope rows (for example `{ owner_id: { _eq: X-Hasura-User-Id } }`) and list `columns` explicitly. `filter: {}` (all rows) needs a reason in the plan.
- Set `limit` on select permissions for public-facing roles.
- Insert/update permissions: use `check` and `set` (column presets) rather than trusting client input for ownership columns.

## Actions and event triggers
- Actions call the NestJS API (`handler: "{{ACTION_BASE_URL}}/api/..."`); the handler validates input like any controller and checks `session_variables`.
- Event triggers call `/api/events/<name>`; handlers must be idempotent (Hasura retries).

## Rules
- Never edit metadata through the console and forget to export: this repo is the source of truth. The console is disabled in compose.
- Metadata and migrations change in the same commit as the code that depends on them.
- `make hasura-check` runs inside `make check` whenever `hasura/` changed.
- Hasura CLI for this worktree: `make hasura ARGS="migrate status --database-name default"`; seeds: `make hasura-seed`.

---
name: hasura
description: Hasura GraphQL Engine v2 in a project repo - metadata as code, migrations, seeds, row and column permissions, actions and event triggers. Use when a ticket changes the database schema, GraphQL exposure, permissions, actions or event triggers.
---

# Hasura v2

Interim skill: no official Hasura skill exists, so this one stays ours (`docs/factory/SPEC.md` section 7). The repo's own commands come from its profile or the plan; this skill is about how to write the changes.

## Layout (the usual Hasura CLI project)
```
<hasura dir>/
  config.yaml
  metadata/databases/<source>/tables/tables.yaml        # one "!include" per table
  metadata/databases/<source>/tables/<schema>_<table>.yaml
  metadata/actions.yaml, actions.graphql, cron_triggers.yaml, ...
  migrations/<source>/<unix-ms>_<snake_name>/{up.sql,down.sql}
  seeds/<source>/<name>.sql                             # dev data only
```
Find the Hasura directory and source name in the repo (`config.yaml`, `databases.yaml`) before writing anything.

## Tracking a table
1. A migration creates the table (see the `postgres-migrations` skill).
2. Add `<schema>_<table>.yaml` with `table: {schema, name}`, relationships and permissions.
3. Add its `!include` line to `tables.yaml`.
4. Metadata and migrations change in the same commit as the code that depends on them.

## Permissions
- Default deny: a role sees nothing unless a permission exists.
- Always scope rows with `filter` (e.g. `{ owner_id: { _eq: X-Hasura-User-Id } }`) and list `columns` explicitly. `filter: {}` needs a reason in the plan.
- Set `limit` on select permissions for public-facing roles.
- Insert/update: use `check` and `set` (column presets) for ownership columns; never trust client input for them.

## Actions and event triggers
- Action handlers validate input like any endpoint and check `session_variables`.
- Event trigger handlers must be idempotent: Hasura retries.

## Verify
The repo's CI (or its profile `check`) applies migrations and metadata and fails on inconsistency. If neither does, say so in the plan: the reviewer can't trust untested metadata.

Docs: https://hasura.io/docs/2.0/

---
name: postgres-migrations
description: How to write PostgreSQL schema migrations in a project repo, keep them reversible, and which changes count as destructive and need the human migration gate. Use whenever a ticket adds, alters or drops tables, columns, indexes, constraints or data.
---

# PostgreSQL migrations

Interim skill, to be complemented by the vendored official Postgres skills (`docs/factory/SPEC.md` section 7). Use the repo's own migration tool and folder (Hasura migrations, or whatever the repo uses); find an existing migration and follow its format.

## Style
- Plain SQL, schema-qualified (`public.notes`). One logical change per migration.
- Always a `down` that exactly reverses `up`. If a step can't be reversed without data loss, say so in a comment and in the plan.
- `CREATE INDEX CONCURRENTLY` for indexes on large existing tables (outside a transaction).
- Add `NOT NULL` columns as nullable + backfill + `SET NOT NULL` in separate steps, or with a default.
- Constraints in the database, not only in DTOs. `timestamptz` timestamps, `uuid DEFAULT gen_random_uuid()` ids, snake_case names.
- Never edit a migration that has been merged to `main`; add a new one.

## Destructive = needs the migration gate
A migration is **destructive** if it can lose or reinterpret existing data:
- `DROP TABLE`, `DROP COLUMN`, `DROP SCHEMA`, `TRUNCATE`, `DELETE`/`UPDATE` of existing rows
- renaming a table or column, changing or narrowing a column type
- adding `NOT NULL`, `UNIQUE` or `CHECK` to a column with existing data
- any data rewrite or backfill

Process: the advisor marks it in the plan with `⚠ DESTRUCTIVE MIGRATION`; a human posts an explicit approval comment on the ticket; only then may the coder write it. The reviewer blocks unapproved destructive SQL.

## Verify
The repo's CI applies the migrations to a real database. Say in the PR how `down` was checked; if CI doesn't apply migrations, say so in the plan.

Docs: https://www.postgresql.org/docs/current/

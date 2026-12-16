---
name: postgres-migrations
description: How to write Postgres schema migrations here (Hasura migration format), keeping them reversible, and which changes count as destructive and need the human migration gate. Use whenever a change adds, alters or drops tables, columns, indexes, constraints or data.
---

# Postgres migrations

Migrations live in `hasura/migrations/default/<unix-ms>_<snake_name>/` with `up.sql` and `down.sql`. Use `date +%s%3N` for the timestamp. One logical change per migration.

## Style
- Plain SQL, schema-qualified (`public.notes`).
- Always write `down.sql` that exactly reverses `up.sql`. If a step can't be reversed without data loss, say so in a comment and in the plan.
- `CREATE INDEX CONCURRENTLY` for indexes on existing large tables (and no transaction in that migration).
- Add `NOT NULL` columns as nullable + backfill + `SET NOT NULL` in separate migrations, or with a default.
- Constraints and checks in the database, not only in DTOs.
- Never edit a migration that has been merged to `main`; add a new one.
- Timestamps `timestamptz`, ids `uuid DEFAULT gen_random_uuid()`, names snake_case.

## Destructive = needs the migration gate
A migration is **destructive** if it can lose or reinterpret existing data:
- `DROP TABLE`, `DROP COLUMN`, `DROP SCHEMA`, `TRUNCATE`, `DELETE`/`UPDATE` of existing rows
- renaming a table or column (breaks readers), changing a column type, narrowing a type (`text` -> `varchar(50)`)
- adding `NOT NULL` or a `UNIQUE`/`CHECK` constraint to a column with existing data
- any data rewrite/backfill

Process: the advisor marks it in the plan with `⚠ DESTRUCTIVE MIGRATION`; a human must post an explicit approval comment on the ticket; only then may the coder write it. The reviewer blocks unapproved destructive SQL.

## Verify
`make hasura-check` applies all migrations to this worktree's database and fails if any are pending or metadata is inconsistent. To prove `down.sql` works, roll back and re-apply:
```
make hasura ARGS="migrate apply --down 1 --database-name default"
make hasura-check ALL=1
```

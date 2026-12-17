---
paths:
  - "hasura/**"
  - "**/*.repository.ts"
---
# Database and Hasura
- Schema changes only through Hasura migrations: `hasura/migrations/default/<unix-ms>_<name>/{up,down}.sql`, always with a working `down.sql`. The app never creates or alters schema.
- Destructive migrations need the migration gate (CLAUDE.md rule 5).
- DB columns snake_case, mapped to camelCase in repositories.
- Hasura metadata is code in `hasura/metadata/`; permissions are explicit (columns + row filter).
- Details: `.claude/skills/postgres-migrations/SKILL.md`, `.claude/skills/hasura/SKILL.md`.

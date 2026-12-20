---
paths:
  - "**/migrations/**"
  - "**/metadata/**"
  - "**/*.repository.ts"
---
# Database and Hasura
- Schema changes only through the repo's migrations, always with a working `down`. The app never creates or alters schema.
- Destructive migrations need the migration gate (CLAUDE.md rule 5).
- DB columns snake_case, mapped to camelCase in repositories.
- Hasura metadata is code; permissions are explicit (columns + row filter).
- Details: `.claude/skills/postgres-migrations/SKILL.md`, `.claude/skills/hasura/SKILL.md`.

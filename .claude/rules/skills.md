# Skills: which apply, and how they're tailored here

Most skills in `.claude/skills/` are **vendored** from their maintainers and pinned in `.claude/skills/vendor.lock.json`. Never edit them (`make check` fails if one changes); local guidance goes in this file. Update them with `make skills-update` as a reviewed PR.

**Order of precedence:** the repo's own `CLAUDE.md` / `AGENTS.md` and existing code > `CLAUDE.md` and `.claude/rules/` of the hub > the skills.

| Area | Skills |
|---|---|
| NestJS | `nestjs`, `nestjs-feature`, `nestjs-testing`, `nestjs-data`, `nestjs-auth`, `nestjs-production` (nestjs/agent-skills) |
| PostgreSQL | `supabase-postgres-best-practices`, `design-postgres-tables`, `postgres-database-migration` (Supabase, Timescale); ours: `postgres-migrations` (the migration gate) |
| Hasura v2 | ours: `hasura` |
| Valkey | `valkey` (valkey-io) |
| S3-compatible storage | ours: `s3` |
| OpenSearch | ours: `opensearch` |
| Security review | `sentry-security-review`, `find-bugs`, `gha-security-review` (Sentry), `sharp-edges`, `differential-review` (Trail of Bits) |
| Compliance | ours: `owasp-secure-coding` (always), and per project `gdpr`, `soc2-iso27001`, `pci-dss`, `hipaa` |

## Overrides of the vendored skills
- **No services, no Docker.** Where a skill says to start a database, cache, search engine or container, or to scaffold a new project, don't: the factory works in existing repos and leaves service tests to the repo's CI.
- **Never touch a live or production database.** `postgres-database-migration` describes testing against a copy of production and running migrations; here you only write the migration files. Our `postgres-migrations` skill and the destructive-migration gate win.
- **Data access follows the repo.** Hasura and the repo's existing data layer come first; `nestjs-data`'s Drizzle/TypeORM recipes apply only if the repo already uses them. New dependencies only when the plan names them (`git.md`).
- **No telemetry or accounts.** Don't add `@nestjs/observe` or any other service that sends data, and don't ask the user to link accounts, unless the plan says so.
- **Security skills report, they don't fix.** In the reviewer and compliance steps, findings go into the review; code changes stay with the coder. `allowed-tools` in a skill never lifts the guard hook or the gates.

## House conventions the vendored skills don't cover
- **Valkey keys:** `<app>:<domain>:<entity>:<id>[:<facet>]`, lowercase. Every cache key has a TTL; no TTL needs a written reason. Write the database first, then delete the affected keys.
- **Tests** create uniquely tagged data (keys, rows, objects, indexes) and delete only what they created; never `FLUSHALL`, `TRUNCATE` shared tables or delete buckets.
- **NestJS:** thin controllers, DTOs with validation for every input, services throw Nest HTTP exceptions, and driver errors never reach clients (`api.md`).

---
name: nestjs
description: NestJS conventions for apps/api - module/controller/service/repository layout, dependency injection, DTO validation, error handling, and unit + integration testing patterns. Use when adding or changing anything under apps/api or libs/ that uses NestJS.
---

# NestJS in this repo

Reference implementation: `apps/api/src/app/notes/` (example module) and `apps/api/src/app/health/`.

## Layout (one folder per feature)
```
apps/api/src/app/<feature>/
  <feature>.module.ts        # imports, providers, exports
  <feature>.controller.ts    # HTTP only: routing, pipes, status codes
  <feature>.service.ts       # business rules; throws Nest HTTP exceptions
  <feature>.repository.ts    # SQL via the PG_POOL provider; no business rules
  dto/<verb>-<thing>.dto.ts  # class-validator DTOs for input
  <thing>.ts                 # plain domain types (interfaces)
  *.spec.ts                  # unit tests, next to the code
  <feature>.int-spec.ts      # integration test against real services
```
Register the module in `app.module.ts`. Shared code used by several apps goes in `libs/` (create with `pnpm exec nx g @nx/nest:library libs/<name>`).

## Rules
- **Controllers are thin.** No SQL, no business logic. Use pipes: `ParseUUIDPipe`, `ParseIntPipe`, `DefaultValuePipe`.
- **Validation:** every body/query object is a DTO class with `class-validator` decorators. The global `ValidationPipe` (`configure-app.ts`) uses `whitelist` + `forbidNonWhitelisted` + `transform`: unknown fields are a 400.
- **Errors:** throw `NotFoundException`, `BadRequestException`, `ConflictException`, etc. from services. Never return `null` to mean "not found" from a controller. Never leak SQL errors: map unique-violation (`23505`) to `ConflictException` in the repository/service.
- **DI:** inject by class; use `Symbol` tokens for non-class providers (see `PG_POOL`). No `new Service()` outside tests.
- **SQL:** parameterised queries only (`$1, $2`). Never build SQL with string concatenation from input. Schema is owned by Hasura migrations, never by the app.
- **Config:** read `process.env` in one place per concern (see `databaseUrl()`), fail fast with a clear message.
- **Naming:** files kebab-case, classes PascalCase, DB columns snake_case mapped to camelCase in the repository.
- `apps/api` is ESM (Nest 12) bundled by webpack; tests run Jest with `--experimental-vm-modules` (set by Nx).

## Testing
- **Unit (`make test`):** `Test.createTestingModule` with the class under test and `useValue` mocks for its dependencies. Mock the repository in service tests; mock the service in controller tests. Name tests after the plan's test case ids: `it('AC1-T1 rejects an empty title', ...)`.
- **Integration (`make test-int`):** `*.int-spec.ts`, full `AppModule` + `configureApp()` + `supertest`, against this worktree's Postgres/Hasura/Valkey/OpenSearch (a human starts them with `make up` on the host). Create data with a unique per-run tag and delete only what you created in `afterAll`. See `notes.int-spec.ts` (if the example module was kept).
- New integration test files are picked up automatically by `apps/api/jest.int.config.cts`.

## Commands
- `pnpm exec nx g @nx/nest:resource <name> --project api` scaffolds, but then reshape it to the layout above.
- `make test`, `make test-int`, `make lint`, `make typecheck`, `make check`.

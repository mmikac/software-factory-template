---
name: nestjs
description: NestJS conventions for a project repo - module/controller/service/repository layout, dependency injection, DTO validation, error handling, and unit + integration testing patterns. Use when a ticket adds or changes NestJS code.
---

# NestJS

Interim skill, to be replaced by the vendored official `nestjs/agent-skills` (`docs/factory/SPEC.md` section 7). The repo's own conventions (its `CLAUDE.md`, lint config, existing modules) win over this file.

## Layout (one folder per feature)
```
src/.../<feature>/
  <feature>.module.ts        # imports, providers, exports
  <feature>.controller.ts    # HTTP only: routing, pipes, status codes
  <feature>.service.ts       # business rules; throws Nest HTTP exceptions
  <feature>.repository.ts    # data access; no business rules
  dto/<verb>-<thing>.dto.ts  # class-validator DTOs for input
  *.spec.ts                  # unit tests next to the code
```
Before adding a module, find an existing one in the repo and copy its shape.

## Rules
- **Controllers are thin.** No SQL, no business logic. Use pipes: `ParseUUIDPipe`, `ParseIntPipe`, `DefaultValuePipe`.
- **Validation:** every body/query object is a DTO with `class-validator` decorators; a global `ValidationPipe` with `whitelist`, `forbidNonWhitelisted`, `transform`.
- **Errors:** services throw `NotFoundException`, `ConflictException`, etc. Never leak driver errors or stack traces; map unique violations (`23505`) to `ConflictException`.
- **DI:** inject by class; `Symbol` tokens for non-class providers. No `new Service()` outside tests.
- **SQL:** parameterised queries only. The schema is owned by migrations, never by the app.
- **Config:** read `process.env` in one place per concern and fail fast with a clear message.

## Testing
- **Unit:** `Test.createTestingModule` with the class under test and `useValue` mocks. Name tests after the plan's test case ids: `it('AC1-T1 rejects an empty title', ...)`.
- **Integration:** full app module + `supertest` against real services, in whatever way the repo already runs them (usually its CI). Create uniquely tagged data and delete only what you created.

Docs: https://docs.nestjs.com

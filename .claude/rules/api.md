---
paths:
  - "**/*.module.ts"
  - "**/*.controller.ts"
  - "**/*.service.ts"
  - "**/*.repository.ts"
  - "**/dto/**"
---
# API modules (NestJS)
- One folder per feature: module, controller, service, repository, `dto/`, specs. Follow the repo's existing modules first.
- Controller (HTTP only) → service (business rules) → repository (parameterised SQL only).
- DTOs with `class-validator` for every input.
- Services throw Nest HTTP exceptions. Never leak driver errors or stack traces to clients.
- Fail fast on missing config with a clear message.
- Details: the `nestjs-*` skills; how they apply here: `skills.md`.

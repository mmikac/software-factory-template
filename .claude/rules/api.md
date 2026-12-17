---
paths:
  - "apps/**"
  - "libs/**"
---
# API modules
- One folder per feature in `apps/api/src/app/<feature>/`: module, controller, service, repository, `dto/`, specs.
- Controller (HTTP only) → service (business rules) → repository (parameterised SQL only). Example (unless `make init` removed it): `apps/api/src/app/notes/`.
- DTOs with `class-validator` for every input.
- Services throw Nest HTTP exceptions (`NotFoundException`, `ConflictException`, ...). Never leak driver errors or stack traces to clients.
- Fail fast on missing config with a clear message.
- Details: `.claude/skills/nestjs/SKILL.md`.

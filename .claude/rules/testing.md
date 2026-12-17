---
paths:
  - "**/*.spec.ts"
  - "**/*.int-spec.ts"
  - "**/jest*.config.cts"
---
# Tests
- Unit tests (`*.spec.ts`) next to the code; `make test`.
- Integration tests (`*.int-spec.ts`) run against this worktree's services; `make test-int`. They create uniquely tagged data and delete only what they created.
- Name tests after the plan's test case ids (`AC1-T1 ...`).
- Tests first: write them from the approved test cases and see them fail before writing code. Never skip, weaken or delete a test to get green.

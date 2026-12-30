---
paths:
  - "**/*.spec.ts"
  - "**/*.int-spec.ts"
  - "**/*.test.ts"
  - "**/jest*.config.*"
---
# Tests
- Unit tests next to the code; they run in the repo's local checks (its profile `check`, or the commands named in the plan).
- Tests that need services (database, cache, search, storage) run the way the repo already runs them, usually its CI. The factory never starts services. They create uniquely tagged data and delete only what they created.
- Name tests after the plan's test case ids (`AC1-T1 ...`).
- Tests first: write them from the approved test cases and see them fail before writing code. Never skip, weaken or delete a test to get green.

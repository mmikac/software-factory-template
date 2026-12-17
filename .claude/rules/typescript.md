---
paths:
  - "**/*.ts"
  - "**/*.cts"
---
# TypeScript
- Strict mode. No `any` without a comment saying why (`no-explicit-any` is a lint error; disable it on that line with the reason).
- **No `.js`/`.mjs` files.** Configs are `.ts` (or `.cts` where a tool needs CommonJS).
- Scripts Node runs directly (`.claude/hooks/`, `scripts/factory/`) are `.ts` with erasable syntax only (no enums, namespaces or parameter properties) and import with `.ts` extensions. `tsconfig.scripts.json` type-checks them in `make test-hooks`.
- Names: files kebab-case, classes PascalCase. Unused variables are lint errors (prefix with `_` if intentional).

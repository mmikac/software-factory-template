# Commits, branches, dependencies
- Commits are small: `type(<TICKET-ID>): summary` (`test`, `feat`, `fix`, `refactor`, `chore`, `docs`).
- Branch: `<git.branch_prefix><ticket-id>` from `factory.config.yaml` (default `claude/<ticket-id>`).
- Add only the dependencies the plan needs, with `pnpm add` in the workspace root; say why in the PR.

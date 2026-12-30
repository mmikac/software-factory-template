# Commits, branches, dependencies
- Commits are small: `type(<TICKET-ID>): summary` (`test`, `feat`, `fix`, `refactor`, `chore`, `docs`).
- Branch: `<prefix><ticket-id>`, e.g. `bugfix/shop-12`. The ticket's type or label decides the prefix (`feature/`, `bugfix/`, `hotfix/`, `chore/`; `git` in `factory.config.yaml`). The factory creates it: never rename it or switch to another.
- Add only the dependencies the plan needs, with `pnpm add` in the workspace root; say why in the PR.

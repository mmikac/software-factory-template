# 0012. Factories take template updates with `make factory-update`

- Status: Accepted
- Date: 2026-12-22
- Deciders: project owner

## Context
With one factory per project (0010), each factory is a copy of the template. Fixes and new features land in the template; each factory needs them without losing its own setup, and without an unreviewed change reaching agents that act on real repos.

## Decision
`make factory-update [TEMPLATE=<git url>]` (scripts/factory/update.ts):
1. needs a clean working tree; adds the `template` remote the first time;
2. fetches the template's branch and merges it on a **new local branch** (`<prefix>template-update-<stamp>`), never on `main`, never pushing;
3. keeps the factory's own files (`project.yaml`, `.mcp.json`, `profiles/`) at this factory's version, whatever the template holds;
4. for a factory made with "Use this template" (no shared history), merges with `--allow-unrelated-histories`, the template winning where a file differs: the PR diff is the review;
5. installs dependencies if the lockfile changed and runs `make check`; then the human pushes the branch and merges it as a PR like any other.

## Alternatives considered
- **Copy changes by hand.** Against: updates get skipped; factories drift.
- **Ship the factory as a package or Claude Code plugin.** For: versioned installs. Against: hooks, settings and docs live in the repo and are reviewed there; a plugin can't carry all of it today.
- **Rebase onto the template.** Against: rewrites the factory's history and needs a force-push, which the factory forbids.

## Consequences
- Template-owned files should not be edited in a factory; local changes to them become merge conflicts. Local guidance belongs in the factory's own files or a project repo's `CLAUDE.md`.
- Every update is a reviewed PR with `make check` green, the same gate as any change to the factory.

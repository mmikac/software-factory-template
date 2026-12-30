# 0016. Ask only for connections in make init; change settings in the Factory UI

- Status: Accepted (extends 0011)
- Date: 2026-12-30
- Deciders: project owner

## Context
`make init` asked eight more questions after the board and the repos: compliance, storage, budgets, a branch prefix, a port. Nobody can answer most of them well before the first ticket, all have good defaults, and changing an answer later meant editing YAML by hand. The Factory UI could only write the questions chat (0011).

## Decision
- **`make init` asks only what has no default:** the project's name, the tracker with its board and key, and the repos.
- **The UI gets a Settings panel** that edits a fixed list: compliance, storage, active sprint only, branch prefixes, budgets, UI port. `scripts/factory/settings.ts` is the only place that defines them: kind, limits, default, and where they live. Init uses it to check an answers file.
- **`project.yaml` stays the only record.** Saving keeps its comments and other keys, replaces the file in one step, and refuses when the file changed since the page read it. Overrides equal to the template's default are not written, so better defaults still arrive with `make factory-update`.
- **Same protection as the chat:** own Origin, the page's request token, JSON under 32 KB; unknown keys and values outside the limits are refused and nothing is written.

## Alternatives considered
- **Settings in the database (0014).** Simple to write. Against: not shared with the team, no review, no history.
- **Any key of `factory.config.yaml` in the UI.** More complete. Against: statuses, models and license rules break the factory when wrong; they stay a deliberate edit.
- **Keep the questions, with Enter for the default.** No new write path. Against: that is what people found tedious, and it does not help later.

## Consequences
- The UI can now raise a ticket's budget. That is a human's decision, and it shows in `git diff project.yaml`; agents still must not touch it (CLAUDE.md rule 9).
- Changes are on this laptop until `project.yaml` is committed; the panel says so.
- A run that is already going keeps the settings it started with; the port needs a restart of `make ui`.

# 0001. The factory is a hub that projects are linked to, not installed into

- Status: Accepted (refined by [0010](0010-one-factory-per-project.md): one factory per project)
- Date: 2026-12-21
- Deciders: project owner

## Context
A project is one tracker board and several GitHub repos (API, web, mobile, infra, libraries). The factory must work on new and existing projects without changing how their repos are built, reviewed or deployed, and one developer may run several projects.

## Decision
The factory is its own repo (the hub), run locally by each developer. `make add-project` links a board and any number of repos; the hub clones them next to itself (`<hub>.workspace/<project>/`) and works in per-ticket worktrees. Repos receive only normal PRs; no factory file is committed into them. What the hub needs to know about a repo (commands, conventions) is its profile, proposed by the scout and approved by a human.

## Alternatives considered
- **Install the factory into each repo** (first Phase 1 build). For: everything in one place. Against: a copy per repo to keep in sync, factory changes mixed into product PRs, no cross-repo tickets, no cross-repo context.
- **A hosted service.** For: shared state, always on. Against: holds every team's code and tokens centrally; much larger security and operations burden; not needed for one developer's flow.

## Consequences
- Cross-repo tickets and one graph across repos become possible.
- The hub must learn each repo (scout and profiles) and must never run an unapproved command.
- Each developer's hub is independent; coordination between developers happens through the tracker (tickets assigned to me, the `claude-working` lock).

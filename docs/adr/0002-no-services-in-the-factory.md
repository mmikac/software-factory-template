# 0002. The factory runs no services; the stack is knowledge (skills)

- Status: Accepted
- Date: 2026-12-21
- Deciders: project owner

## Context
The projects use NestJS, Hasura v2, PostgreSQL, Valkey, S3-compatible storage and OpenSearch. An early build ran these in Docker per worktree so integration tests could run locally. The factory's job is to write and review code, not to operate the stack.

## Decision
The factory starts no databases, caches, search engines or containers, and agents may not run Docker. The stack is knowledge: skills the agents load when a ticket touches that area. "Done" is each touched repo's approved local `check` plus that repo's CI green on the PR; tests that need services run in the repo's CI.

## Alternatives considered
- **Services per worktree in Docker.** For: fast local feedback on integration tests. Against: duplicates each repo's own test setup, needs Docker access (root-equivalent on the host) inside the sandbox, port juggling, heavy laptops, and drifts from what CI really runs.
- **Ephemeral cloud environments per ticket.** For: realistic. Against: cost and infrastructure the factory would have to own. Revisit only if repo CI is too slow to be the feedback loop.

## Consequences
- The hub is light, needs no Docker, and the sandbox can stay tight.
- Feedback on service-backed tests waits for CI; the coder must keep fix rounds small, and the budget counts them.
- Each repo's CI quality bounds the factory's quality: branch protection with required checks is a prerequisite (SETUP section 5).

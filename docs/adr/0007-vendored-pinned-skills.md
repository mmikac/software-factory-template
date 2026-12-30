# 0007. Official skills vendored, pinned and hashed; local guidance in an overlay

- Status: Accepted
- Date: 2026-12-21
- Deciders: project owner

## Context
Agents need production-grade knowledge of NestJS, PostgreSQL, Valkey, Hasura v2, S3, OpenSearch and security review. Several maintainers publish skills. A skill runs with the agent's permissions, so it is code from a supply-chain point of view.

## Decision
Skills from their maintainers are copied **unmodified** into `.claude/skills/<name>/` with their license and pinned in `.claude/skills/vendor.lock.json` (repo, commit, license, content hash); `make check` fails if one changes. Skills that ship scripts are not vendored. Our guidance and overrides live in `.claude/rules/skills.md` (always loaded); we write skills only where none exists (Hasura v2, S3, OpenSearch, compliance). `make skills-update` shows upstream changes, applied as reviewed PRs.

## Alternatives considered
- **Install skills from upstream at run time.** For: always current. Against: unreviewed code with agent permissions; changes behaviour silently.
- **Fork and edit them.** For: tailored. Against: merges on every update; licenses such as CC-BY-SA make edits share-alike.
- **Write all skills ourselves.** For: full control. Against: worse than the maintainers' own, and ours to keep current.

## Consequences
- Updates are deliberate and reviewed; the lock file is the audit trail.
- Where upstream advice conflicts with ours (services, telemetry, data access), the overlay wins by stated precedence.

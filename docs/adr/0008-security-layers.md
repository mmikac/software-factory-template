# 0008. The guard hook is a guard rail; the sandbox and branch protection are the boundaries

- Status: Accepted
- Date: 2026-12-21
- Deciders: project owner

## Context
Agents read untrusted text (tickets, comments, code, CI logs) and hold GitHub and tracker access. The PreToolUse guard hook blocks the known dangerous commands by parsing command text, which a shell can always rephrase.

## Decision
Security rests on layers with stated strength (`docs/factory/SECURITY.md`): human gates enforced by GitHub branch protection with required checks, the devcontainer's network allowlist and filesystem limits for unattended runs, Claude Code's permission rules, and the guard hook as a guard rail against mistakes and common injections. No layer is relaxed because another one "blocks it".

## Alternatives considered
- **Make the guard hook the boundary** (more parsing, more rules). For: one place. Against: an arms race against shell syntax that can't be won; false confidence.
- **Allowlist-only shell** (agents may run only listed commands). For: much stronger. Against: the coder needs each repo's own tooling; revisit for read-only agents, which already have a narrow list.

## Consequences
- Unattended runs only in the devcontainer.
- Branch protection on every linked repo and on the hub is a setup requirement (SETUP section 5); `make add-project` warns about linked repos without it.
- The hook may over-block harmless commands that mention a blocked name; that is accepted.

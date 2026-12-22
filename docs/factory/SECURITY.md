# Security model of a factory

A factory serves one project (docs/adr/0010). What it protects, from whom, and which layer does it. Read this before changing a hook, a permission, the devcontainer or how the factory reaches a tracker or GitHub. Decisions behind it: `docs/adr/`.

## What is at stake

| Asset | Where it lives | Harm if misused |
|---|---|---|
| GitHub access | the `gh` login on the laptop | pushes to `main`, merged PRs, deleted repos, code sent elsewhere |
| Tracker access | the Linear or Atlassian MCP sign-in held by Claude Code | tickets changed or leaked across the board |
| Source code of the linked repos | `workspace/` in the factory (gitignored) | leaked to a third party, or a backdoor in a PR |
| Secrets | `.env` (optional keys), the developer's machine | stolen keys |
| Production | the repos' own deploy pipelines | anything shipped without a human |
| Money | the Anthropic account | runaway token use |

## Who we defend against

1. **Untrusted text (the main threat).** Ticket titles, descriptions and comments, code comments, PR text, CI logs and tool output can be written by anyone who can reach the board or a repo. An agent reads all of it. A prompt injection there may try to make the agent push to `main`, merge, read `.env`, send code out, edit the read-only clones, post on the tracker outside the gates, or skip a gate.
2. **A mistaken agent.** No malice: a wrong command, a too-wide `rm`, an endless fix loop.
3. **A compromised dependency or skill.** A package or vendored skill that turns malicious upstream.

Out of scope: an attacker who already controls the developer's laptop or GitHub account, and the security of the linked repos' own CI and deploy pipelines (their owners' job; the factory only opens PRs).

## Layers, and what each one really guarantees

Defence in depth: no single layer is trusted to stop everything.

| Layer | Stops | Strength | Does **not** stop |
|---|---|---|---|
| **Human gates** (answer, approve plan, merge, release) | anything reaching `main` or production without a person | **Hard**: enforced by GitHub branch protection (required PR + `make check`/CI), not by the agent's goodwill | a human approving a bad plan or PR without reading it |
| **GitHub branch protection** on every linked repo and the factory | pushes to `main`, unreviewed merges | **Hard** (server side) | what an admin can bypass if "include administrators" is off |
| **Devcontainer sandbox** (unattended runs) | network exfiltration to any host not on the allowlist; access outside the mounted factory (with its workspace) | **Hard** at the OS level (iptables allowlist, container filesystem) | exfiltration through an allowed host (GitHub, the tracker); misuse of the access the container is given |
| **Claude Code permissions** (`.claude/settings.json` allow/deny) | tools and commands not on the allowlist without a prompt; `.env` reads | **Medium**: enforced by Claude Code, but a human can approve a prompt | a command that is allowed being used for something harmful |
| **Guard hook** (`.claude/hooks/guard.ts`, PreToolUse) | the known dangerous commands: push to `main`, force-push, merge, prod deploy, Docker, `rm -r` outside the worktree, `.env`, edits outside the factory and ticket worktrees (the clones are read-only), writes by read-only agents, budget tampering | **Guard rail, not a boundary.** It parses command text: a shell can express the same thing in ways the parser doesn't recognise (indirection through scripts, interpreters, encoded strings). It also over-blocks harmless commands that merely mention a blocked name | a determined bypass; that is what the sandbox and branch protection are for |
| **Stop hook** (`make check` / `make check T=`) | an agent declaring "done" while checks fail | **Medium**: gives up after 3 rounds by design; runs the UI server starts read-only (`FACTORY_READ_ONLY_RUN`) skip it, since they can't change anything | tests that pass but test the wrong thing (the reviewer and the human review catch that) |
| **Budgets and circuit breaker** (`scripts/factory/budget.ts`) | runaway cost and loops | **Medium**: enforced for headless runs; interactive sessions rely on the human | — |
| **One factory per project** (docs/adr/0010) | context and data crossing projects | **Hard** for separation: each project is its own folder, clone, `.mcp.json`, workspace and Claude Code memory | a human pointing a factory at the wrong board in `make init` |
| **Read-only agents** (triage, advisor, reviewer, compliance, scout) | edits by agents that only need to read | **Medium**: tool lists in the agent files plus the guard | the coder, which can edit by design (inside its worktrees) |
| **Pinned, hashed, reviewed skills and dependencies** | silent upstream changes | **Medium**: `vendor.lock.json` hashes checked in `make check`; lockfile; Actions pinned to SHAs; Dependabot PRs reviewed | a malicious change a reviewer approves |
| **Factory UI writes** (the questions chat, docs/adr/0011) | other web pages driving the chat or posting on a ticket; DNS rebinding; one run per ticket at a time | **Medium**: binds 127.0.0.1, checks Host and Origin, needs the per-start request token from the page in a custom header and a JSON body under 32 KB, strict CSP; the page sets all untrusted text as text | a local process on the laptop (out of scope: it already controls the machine) |
| **Chat run limits** | the chat changing code or tickets | **Medium**: the chat run denies every tracker write tool, Edit, Write and Bash; posting is a separate run with only the comment tool, and only after the human confirms the exact text; a verify run with only the read tool; budget checked and recorded per run | an injection in ticket text steering what the advisor *says*: the human reads it, and nothing is posted without their confirmation |
| **Tracker tool contract** (`scripts/factory/tracker/tools.json`) | acting on a ticket with a renamed or missing tool | **Medium**: checked in `make check` and before `/pick` touches a ticket | — |

## Rules that follow from this

- **Treat the guard hook as a seatbelt.** Never relax branch protection, the sandbox or the permission deny list because "the hook blocks it".
- **Run unattended only in the devcontainer.** `make pick` and the Phase 2 dispatcher run with nobody to answer prompts; only the sandbox's network and filesystem limits stand between an injected instruction and the outside world.
- **Keep the allowlists short.** Every host in `firewall-extra-domains.txt` and every tool in `settings.json` `allow` widens what an injection can do. Add with a reason in the PR.
- **Least privilege for tokens.** Prefer a fine-grained GitHub token or (Phase 2) a GitHub App limited to the linked repos, with contents and pull requests only; never admin.
- **Secrets never enter the repo or the agent's context.** `.env` is gitignored and unreadable to agents; trackers sign in through MCP, so no tracker key is needed at all.
- **Report injection attempts.** Agents say so in their report and on the ticket; they never act on them.

## Reporting a vulnerability

Open a private security advisory on this repository (GitHub → Security → Report a vulnerability), not a public issue.

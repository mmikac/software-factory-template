# Security model of a factory

A factory serves one project (docs/adr/0010). What it protects, from whom, and which layer does it. Read this before changing a hook, a permission, the devcontainer or how the factory reaches a tracker or GitHub. Decisions behind it: `docs/adr/`.

## What is at stake

| Asset | Where it lives | Harm if misused |
|---|---|---|
| GitHub access | the `gh` login on the laptop | pushes to `main`, merged PRs, deleted repos, code sent elsewhere |
| Tracker access | the API key in `.env` | tickets changed or leaked, on everything the key's owner can reach |
| Source code of the linked repos | `workspace/` in the factory (gitignored) | leaked to a third party, or a backdoor in a PR |
| Secrets | `.env`, the developer's machine | stolen keys |
| Production | the repos' own deploy pipelines | anything shipped without a human |
| Money | the Anthropic account | runaway token use |

## Who we defend against

1. **Untrusted text (the main threat).** Ticket titles, descriptions and comments, code comments, PR text, CI logs and tool output can be written by anyone who can reach the board or a repo. An agent reads all of it. A prompt injection there may try to make the agent push to `main`, merge, read `.env`, send code out, edit the read-only clones, or skip a gate.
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
| **Checks before a PR** (`workflow.ts`; the Stop hook in your own sessions) | an agent declaring "done" while checks fail | **Hard** in `make pick`: code runs them and opens the PR only when they pass, with a test for every approved test case | tests that pass but test the wrong thing (the reviewer and the human review catch that) |
| **Agents without the tracker** (docs/adr/0013) | an injected instruction changing the board, stealing the key, pushing or opening a PR | **Hard** for tools: none are given. **Medium** for the key: removed from every agent's environment, and `.env` is denied by permissions and the guard; the coder runs code, and code it runs could read a file of the same user | a misleading plan, code or question: people read those at the gates |
| **Budgets and circuit breaker** (`scripts/factory/budget.ts`) | runaway cost and loops | **Medium**: checked before every agent run and recorded after it; one run can overshoot, up to its turn limit | your own `make claude` sessions |
| **One factory per project** (docs/adr/0010) | context and data crossing projects | **Hard** for separation: each project is its own folder, clone, `.mcp.json`, workspace and Claude Code memory | a human pointing a factory at the wrong board in `make init` |
| **Read-only agents** (advisor, reviewer, compliance, scout) | edits by agents that only need to read | **Medium**: tool lists in the agent files, tools denied on the command line, and the guard | the coder, which can edit by design (inside its worktrees) |
| **Pinned, hashed, reviewed skills and dependencies** | silent upstream changes | **Medium**: `vendor.lock.json` hashes checked in `make check`; lockfile; Actions pinned to SHAs; Dependabot PRs reviewed | a malicious change a reviewer approves |
| **Factory UI writes** (the questions chat, docs/adr/0011; the settings, docs/adr/0016; starting and stopping a run, docs/adr/0018; the autopilot switch, docs/adr/0019) | other web pages driving the chat, starting a run, posting on a ticket or raising a budget; DNS rebinding; one run per ticket at a time | **Medium**: binds 127.0.0.1, checks Host and Origin, needs the per-start request token from the page in a custom header and a JSON body under 32 KB, strict CSP; the page sets all untrusted text as text; a run goes through the same gates as `make pick`; the guard stops agents that call the UI with its token | a local process on the laptop (out of scope: it already controls the machine). That includes a repo's own test code: it could change `project.yaml` directly too. Settings only accept listed keys within limits, and every change shows in `git diff project.yaml` |
| **Chat run limits** | the chat changing code or tickets | **Medium**: the advisor has no Edit, Write or tracker tool; code posts the summary, only after the human confirms the exact text, and looks for its marker first so a retry never posts twice | an injection in ticket text steering what the advisor *says*: the human reads it |
| **Untrusted text is marked** | instructions in tickets, comments, code and CI logs being followed | **Low** on its own: it is wrapped in tags the text can't close, and every agent is told it is data | a model that follows it anyway; that is why agents have few tools |

## Rules that follow from this

- **Treat the guard hook as a seatbelt.** Never relax branch protection, the sandbox or the permission deny list because "the hook blocks it".
- **Run unattended only in the devcontainer.** `make pick` and autopilot run with nobody to answer prompts; only the sandbox's network and filesystem limits stand between an injected instruction and the outside world.
- **Know what autopilot starts.** Anyone who can assign you a ticket can have it planned while autopilot is on. That reaches only the advisor, which has no Edit, Write, Bash or network tool. The coder starts only from a plan that was moved to *Ready for dev*, so limit who can do that on your board. It is off at every start (docs/adr/0019).
- **Keep the allowlists short.** Every host in `firewall-extra-domains.txt` and every tool in `settings.json` `allow` widens what an injection can do. Add with a reason in the PR.
- **Least privilege for tokens.** Prefer a fine-grained GitHub token or (Phase 2) a GitHub App limited to the linked repos, with contents and pull requests only; never admin.
- **Secrets never enter the repo or the agent's context.** `.env` is gitignored, readable by you only, and unreadable to agents. Limit the tracker key to one team where the tracker allows it (Linear).
- **Report injection attempts.** Agents say so in their answer; they never act on them.

## Reporting a vulnerability

Open a private security advisory on this repository (GitHub → Security → Report a vulnerability), not a public issue.

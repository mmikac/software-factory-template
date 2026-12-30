# 0018. Start and stop a ticket from the Factory UI

- Status: Accepted (extends 0011 and 0016)
- Date: 2026-12-30
- Deciders: project owner

## Context
The Factory UI listed the tickets, but every step had to be started in a terminal with `make pick T=<ID>`, while the page showed what had happened up to a minute later. The owner wants to pick a ticket in the list and go on from there, and to see how tickets belong together: which is part of which, and what blocks what.

## Decision
- **A button per ticket starts its next step.** It is named after what will happen (*Plan it*, *Write the plan*, *Build it*, *Continue*, *Check the PRs*). Where a person is next, the page says what to do instead.
- **The UI starts the same program as `make pick T=<ID>`** as its own process and never decides anything itself: the program reads the ticket again and applies the same gates, locks and budgets. It reports its steps as JSON lines (`--report`), so the page shows them as they happen.
- **One run at a time, and it ends with the UI.** *Stop* ends the whole process group: the program, the agent and the checks. Then the UI takes the lock label off. Finished steps are checkpoints (0013), so starting again continues. Ending `make ui` stops the run too: nothing spends tokens unseen.
- **The list is a tree.** The sync also copies each ticket's parent, sub-tickets and links from the tracker. Sub-tickets stand under their parent, blockers before what they block. A ticket with an open blocker can still be started; the page says what it waits for.

## Alternatives considered
- **Wait for the dispatcher (Phase 2).** It picks tickets by itself. Against: choosing one by hand is useful with or without it, and the dispatcher can use the same reports.
- **Run the workflow inside the UI server.** No second process. Against: checks and git run synchronously and would freeze the page, and a crash would take both down.
- **Let runs outlive the UI.** Closing the terminal would not stop work. Against: an agent that spends tokens with nothing on screen to show or stop it.
- **Approve plans in the UI as well.** One place less to visit. Against: the approval is the record on the ticket that the team sees; it stays in the tracker for now.

## Consequences
- The UI can now spend tokens and change tickets and branches, as `make pick` does. The protection is the one of 0011: own Origin, the page's request token, JSON only. The guard also stops agents from calling it with that token.
- Tokens of an agent that is stopped halfway are not in the ticket's budget: Claude Code reports them only at the end. The same is true for Ctrl-C in a terminal.
- Several tickets at once stay a Phase 3 item: they share the clones in `workspace/`.

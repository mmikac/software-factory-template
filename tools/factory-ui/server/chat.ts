// The clarification chat behind the Factory UI (docs/adr/0011).
//
// Every message is one headless advisor run (scripts/factory/claude.ts) in the ticket's own
// session: read-only tools, no tracker access, inside the ticket's budget. The factory's own
// code posts the summary once the human confirms it. One run per ticket at a time.

import { listThreads, SUMMARY_PROMPT, chatPrompt, chatSystemPrompt, commentBody, readThread, validateMessage, validateSummary, writeThread, type Thread } from '../../../scripts/factory/chat.ts';
import { AgentError, BudgetError, createAgent, type Agent } from '../../../scripts/factory/claude.ts';
import { recordEvent } from '../../../scripts/factory/events.ts';
import type { TrackerAdapter } from '../../../scripts/factory/tracker/adapter.ts';
import { openTracker } from '../../../scripts/factory/tracker/index.ts';
import { ticketBackground } from '../../../scripts/factory/workflow.ts';

const TIMEOUT_MS = 10 * 60_000;

/** An error the UI can show as is (no internals). */
export class ChatError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export interface ChatDeps {
  agent: Agent;
  /** Opened when needed, so the UI also runs before the key is set. */
  tracker: () => TrackerAdapter;
}

export class ChatService {
  private readonly busy = new Set<string>();
  private readonly factory: string;
  private readonly deps: ChatDeps;

  constructor(factory: string, deps: ChatDeps = { agent: createAgent(factory), tracker: () => openTracker(factory) }) {
    this.factory = factory;
    this.deps = deps;
  }

  /** Open and recently resolved threads, newest first. */
  list(): Thread[] {
    return listThreads(this.factory);
  }

  get(ticket: string): Thread {
    let t: Thread | undefined;
    try {
      t = readThread(this.factory, ticket);
    } catch (e) {
      throw new ChatError(400, (e as Error).message);
    }
    if (!t) throw new ChatError(404, `no open questions for ${ticket.toUpperCase()}: a chat opens when the advisor has questions`);
    return t;
  }

  async send(ticket: string, text: unknown): Promise<Thread> {
    const msg = this.wrap(() => validateMessage(text));
    return this.exclusive(ticket, async (t) => {
      this.requireOpen(t);
      const at = new Date().toISOString();
      const background = t.started ? '' : ticketBackground(this.factory, await this.call(() => this.deps.tracker().getTicket(t.ticket)));
      const reply = await this.advisor(t, chatPrompt(t, msg, background));
      const next: Thread = { ...t, started: true, messages: [...t.messages, { role: 'human', text: msg, at }, { role: 'advisor', text: reply, at: new Date().toISOString() }] };
      writeThread(this.factory, next);
      return next;
    });
  }

  /** The advisor's draft of the summary; nothing is posted until the human confirms it. */
  async draftSummary(ticket: string): Promise<string> {
    return this.exclusive(ticket, async (t) => {
      this.requireOpen(t);
      if (!t.started) throw new ChatError(409, 'answer the questions in the chat first');
      return (await this.advisor(t, SUMMARY_PROMPT)).trim();
    });
  }

  /** Posts the human-confirmed summary as one comment and resolves the thread. */
  async resolve(ticket: string, summary: unknown): Promise<Thread> {
    const text = this.wrap(() => validateSummary(summary));
    return this.exclusive(ticket, async (t) => {
      this.requireOpen(t);
      await this.call(async () => {
        const tracker = this.deps.tracker();
        // The marker shows that an earlier try did post it, even if its answer was lost.
        const posted = (await tracker.getTicket(t.ticket)).comments.some((c) => c.body.includes(t.marker));
        if (!posted) await tracker.comment(t.ticket, commentBody(t, text));
      });
      const next: Thread = { ...t, status: 'resolved', summary: text, resolvedAt: new Date().toISOString() };
      writeThread(this.factory, next);
      recordEvent(this.factory, { ticket: t.ticket, step: 'needs-input', note: 'questions resolved in the chat; the plan is next' });
      return next;
    });
  }

  // ---- internals ------------------------------------------------------------------

  private requireOpen(t: Thread): void {
    if (t.status !== 'open') throw new ChatError(409, `the questions of ${t.ticket} are already ${t.status}`);
  }

  private wrap<T>(f: () => T): T {
    try {
      return f();
    } catch (e) {
      throw new ChatError(400, (e as Error).message);
    }
  }

  private async call<T>(f: () => Promise<T>): Promise<T> {
    try {
      return await f();
    } catch (e) {
      throw new ChatError(502, `the tracker did not answer: ${(e as Error).message}`);
    }
  }

  private async exclusive<T>(ticket: string, f: (t: Thread) => Promise<T>): Promise<T> {
    const id = this.get(ticket).ticket;
    if (this.busy.has(id)) throw new ChatError(409, `the advisor is still answering on ${id}`);
    this.busy.add(id);
    try {
      return await f(this.get(id));
    } finally {
      this.busy.delete(id);
    }
  }

  private async advisor(t: Thread, prompt: string): Promise<string> {
    try {
      const a = await this.deps.agent({ ticket: t.ticket, step: 'chat', agent: 'advisor', prompt, systemPrompt: chatSystemPrompt(t), timeoutMs: TIMEOUT_MS, ...(t.started ? { resume: t.sessionId } : { sessionId: t.sessionId }) });
      return a.text;
    } catch (e) {
      // The session exists once Claude Code named it, even if this run then failed: resume it next time.
      if (e instanceof AgentError && e.sessionId && !t.started) writeThread(this.factory, { ...t, started: true });
      throw new ChatError(e instanceof BudgetError ? 409 : 502, e instanceof BudgetError ? `${t.ticket}'s budget or circuit breaker stops it: ${e.message}` : (e as Error).message);
    }
  }
}

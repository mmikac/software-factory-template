// The clarification chat behind the Factory UI (docs/adr/0011).
//
// Every message runs the advisor headless through Claude Code itself:
//   scripts/factory/with-env.sh claude -p <message> --agent advisor --resume <session> ...
// so the chat gets the same agent, hooks, permissions, MCP servers and Claude login as
// /pick, and nothing new to install or hold keys for. Limits per run:
//   chat     the advisor, with every tracker write tool and Edit/Write/Bash denied
//   post     no built-in tools; of the tracker, only the comment tool (and Jira's site lookup)
//   verify   no built-in tools; of the tracker, only reading comments
// Each run is checked against the ticket's budget first and recorded in it after
// (budget.ts, step "chat"). One run per ticket at a time.

import { spawn } from 'node:child_process';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CHAT_TOOLS,
  SUMMARY_PROMPT,
  chatDir,
  chatPrompt,
  chatSystemPrompt,
  commentBody,
  postPrompt,
  readThread,
  validateMessage,
  validateSummary,
  verifyPrompt,
  writeThread,
  type Thread,
} from '../../../scripts/factory/chat.ts';
import { getPath, loadConfig } from '../../../scripts/factory/config.ts';
import { appendEvent, makeEvent } from '../../../scripts/factory/events.ts';
import { workspaceRoot } from '../../../scripts/factory/paths.ts';
import { readProject, type Project } from '../../../scripts/factory/project.ts';

export interface RunResult {
  status: number | null;
  stdout: string;
  stderr: string;
}
export type Runner = (cmd: string, args: string[], opts: { cwd: string; env: NodeJS.ProcessEnv; timeoutMs: number }) => Promise<RunResult>;

const realRunner: Runner = (cmd, args, { cwd, env, timeoutMs }) =>
  new Promise((resolve) => {
    const child = spawn(cmd, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (c: Buffer) => (stdout += c.toString()));
    child.stderr.on('data', (c: Buffer) => (stderr += c.toString()));
    const timer = setTimeout(() => {
      stderr += `\ntimed out after ${Math.round(timeoutMs / 1000)} s`;
      child.kill('SIGTERM');
    }, timeoutMs);
    child.on('error', (e) => {
      clearTimeout(timer);
      resolve({ status: null, stdout, stderr: `${stderr}\n${e.message}` });
    });
    child.on('close', (status) => {
      clearTimeout(timer);
      resolve({ status, stdout, stderr });
    });
  });

/** An error the UI can show as is (no internals). */
export class ChatError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

interface ClaudeJson {
  result?: string;
  is_error?: boolean;
  session_id?: string;
}

/** Tracker tools as Claude Code names them, from the recorded contract (tracker/tools.json). */
const TOOLS_JSON = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../scripts/factory/tracker/tools.json');
function trackerTools(p: Project): string[] {
  const all = JSON.parse(readFileSync(TOOLS_JSON, 'utf8')) as Record<string, { server?: string; tools?: string[] }>;
  const t = all[p.tracker];
  return (t?.tools ?? []).map((n) => `mcp__${t?.server}__${n}`);
}

const READ_ONLY_TOOL = /__(get|list|search|lookup|fetch|atlassianUserInfo)/;

export class ChatService {
  private readonly busy = new Set<string>();
  private readonly factory: string;
  private readonly run: Runner;

  constructor(factory: string, run: Runner = realRunner) {
    this.factory = factory;
    this.run = run;
  }

  /** Open and recently resolved threads, newest first. */
  list(): Thread[] {
    let files: string[];
    try {
      files = readdirSync(chatDir(this.factory)).filter((f) => f.endsWith('.json'));
    } catch {
      return [];
    }
    return files
      .flatMap((f) => {
        try {
          return [JSON.parse(readFileSync(path.join(chatDir(this.factory), f), 'utf8')) as Thread];
        } catch {
          return [];
        }
      })
      .filter((t) => t.status !== 'done')
      .sort((a, b) => (b.messages.at(-1)?.at ?? b.openedAt).localeCompare(a.messages.at(-1)?.at ?? a.openedAt));
  }

  get(ticket: string): Thread {
    let t: Thread | undefined;
    try {
      t = readThread(this.factory, ticket);
    } catch (e) {
      throw new ChatError(400, (e as Error).message);
    }
    if (!t) throw new ChatError(404, `no open questions for ${ticket.toUpperCase()}: /pick opens a chat when the advisor has questions`);
    return t;
  }

  async send(ticket: string, text: unknown): Promise<Thread> {
    const msg = this.wrap(() => validateMessage(text));
    return this.exclusive(ticket, async (t) => {
      this.requireOpen(t);
      const now = new Date().toISOString();
      // Once Claude Code has created the session, later messages resume it, even if this run fails.
      const seen = () => {
        if (!t.started) writeThread(this.factory, { ...this.get(t.ticket), started: true });
      };
      const reply = await this.claude(t, 'chat', chatPrompt(t, msg), [
        '--agent', 'advisor',
        ...(t.started ? ['--resume', t.sessionId] : ['--session-id', t.sessionId]),
        '--append-system-prompt', chatSystemPrompt(t),
        '--disallowedTools', this.chatDenied().join(','),
      ], seen);
      const next: Thread = { ...this.get(t.ticket), started: true, messages: [...this.get(t.ticket).messages, { role: 'human', text: msg, at: now }, { role: 'advisor', text: reply, at: new Date().toISOString() }] };
      writeThread(this.factory, next);
      return next;
    });
  }

  /** The advisor's draft of the summary; nothing is posted until the human confirms it. */
  async draftSummary(ticket: string): Promise<string> {
    return this.exclusive(ticket, async (t) => {
      this.requireOpen(t);
      if (!t.started) throw new ChatError(409, 'answer the questions in the chat first');
      const draft = await this.claude(t, 'chat', SUMMARY_PROMPT, ['--agent', 'advisor', '--resume', t.sessionId, '--append-system-prompt', chatSystemPrompt(t), '--disallowedTools', this.chatDenied().join(',')]);
      return draft.trim();
    });
  }

  /** Posts the human-confirmed summary as one comment, verifies it is there, and resolves the thread. */
  async resolve(ticket: string, summary: unknown): Promise<Thread> {
    const text = this.wrap(() => validateSummary(summary));
    return this.exclusive(ticket, async (t) => {
      this.requireOpen(t);
      const p = this.project();
      const tools = CHAT_TOOLS[p.tracker];
      const name = (n: string) => `mcp__${tools.server}__${n}`;
      const all = trackerTools(p);
      const only = (keep: string[]) => ['--tools', '', '--allowedTools', keep.map(name).join(','), '--disallowedTools', [...all.filter((x) => !keep.map(name).includes(x)), 'mcp__graph'].join(','), '--max-turns', '8'];
      const verify = async (): Promise<boolean> => /^found\b/i.test((await this.claude(t, 'post', verifyPrompt(p.tracker, p.board, t), only(tools.read))).trim());

      // A retry after a lost answer must not post twice.
      const already = t.postAttemptedAt ? await verify() : false;
      if (!already) {
        writeThread(this.factory, { ...t, postAttemptedAt: new Date().toISOString() });
        const posted = await this.claude(t, 'post', postPrompt(p.tracker, p.board, t, commentBody(t, text)), only(tools.post));
        if (!/^posted\b/i.test(posted.trim())) throw new ChatError(502, `the summary was not posted: ${posted.slice(0, 300)}`);
        if (!(await verify())) throw new ChatError(502, `posted, but the comment could not be found on ${t.ticket}. Check the ticket before you press Resolve again.`);
      }
      const next: Thread = { ...this.get(t.ticket), status: 'resolved', summary: text, resolvedAt: new Date().toISOString() };
      writeThread(this.factory, next);
      try {
        appendEvent(this.factory, makeEvent(this.factory, [t.ticket, 'needs-input', '--note', 'questions resolved in the chat; /pick writes the plan next']));
      } catch (e) {
        process.stderr.write(`factory-ui: event not recorded: ${(e as Error).message}\n`);
      }
      return next;
    });
  }

  // ---- internals ------------------------------------------------------------------

  private project(): Project {
    try {
      return readProject(this.factory);
    } catch (e) {
      throw new ChatError(409, (e as Error).message);
    }
  }

  private chatDenied(): string[] {
    return [...trackerTools(this.project()).filter((x) => !READ_ONLY_TOOL.test(x)), 'Edit', 'Write', 'MultiEdit', 'NotebookEdit', 'Bash'];
  }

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

  private async exclusive<T>(ticket: string, f: (t: Thread) => Promise<T>): Promise<T> {
    const t = this.get(ticket);
    if (this.busy.has(t.ticket)) throw new ChatError(409, `the advisor is still answering on ${t.ticket}`);
    this.busy.add(t.ticket);
    try {
      return await f(t);
    } finally {
      this.busy.delete(t.ticket);
    }
  }

  /** One headless Claude Code run for this ticket, inside its budget. Returns the reply text. */
  private async claude(t: Thread, step: string, prompt: string, extra: string[], onSession?: () => void): Promise<string> {
    const env = { ...process.env, FACTORY_READ_ONLY_RUN: '1', FACTORY_TICKET: t.ticket, FACTORY_GRAPH: path.join(workspaceRoot(this.factory), '.graph', 'graph.json') };
    const node = process.execPath;
    const budget = await this.run(node, ['scripts/factory/budget.ts', 'check', t.ticket], { cwd: this.factory, env, timeoutMs: 30_000 });
    if (budget.status === 3) throw new ChatError(409, `${t.ticket}'s budget or circuit breaker stops it: ${budget.stdout.trim() || budget.stderr.trim()}`);
    if (budget.status !== 0) throw new ChatError(500, `budget check failed: ${budget.stderr.trim().slice(0, 300)}`);

    const maxTurns = String(getPath(loadConfig(this.factory), 'budgets.max_turns_per_step') ?? 60);
    const args = ['claude', '-p', prompt, '--output-format', 'json', '--max-turns', maxTurns, '--mcp-config', '.mcp.json', '--strict-mcp-config', ...extra];
    const r = await this.run(path.join('scripts', 'factory', 'with-env.sh'), args, { cwd: this.factory, env, timeoutMs: 10 * 60_000 });

    const runs = path.join(this.factory, '.factory', 'runs');
    mkdirSync(runs, { recursive: true });
    const out = path.join(runs, `${step}-${t.ticket}-${new Date().toISOString().replace(/[-:.]/g, '')}.json`);
    writeFileSync(out, r.stdout);
    await this.run(node, ['scripts/factory/budget.ts', 'record-json', t.ticket, out, '--step', step], { cwd: this.factory, env, timeoutMs: 30_000 });

    let j: ClaudeJson;
    try {
      j = JSON.parse(r.stdout) as ClaudeJson;
    } catch {
      throw new ChatError(502, `Claude Code did not answer (exit ${r.status}): ${r.stderr.trim().split('\n').slice(-3).join(' ').slice(0, 300) || 'no output'}`);
    }
    if (j.session_id) onSession?.();
    if (r.status !== 0 || j.is_error) throw new ChatError(502, `the advisor run failed: ${String(j.result ?? r.stderr).slice(0, 300)}`);
    return String(j.result ?? '');
  }
}

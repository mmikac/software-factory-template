// Ticket runs started from the Factory UI (docs/adr/0018).
//
// A run is the same program as on the command line, for one ticket: it decides what the ticket
// needs next, so the gates, locks and budgets are the same. Here it is only started, watched
// and stopped. It runs in its own process group, so a stop also reaches the agent and the
// checks it started. One run at a time; a run ends with the UI, never unseen in the background.

import { spawn, type ChildProcess } from 'node:child_process';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { stripVTControlCharacters } from 'node:util';
import { getPath, loadConfig } from '../../../scripts/factory/config.ts';
import { parseReport, type At, type RunOutcome } from '../../../scripts/factory/progress.ts';
import { checkTicket, readProject } from '../../../scripts/factory/project.ts';
import { runningTickets, unlock } from '../../../scripts/factory/store.ts';
import { openTracker } from '../../../scripts/factory/tracker/index.ts';
import { ChatError } from './chat.ts';

const MAX_LINES = 50;
const KILL_AFTER_MS = 5000;

export interface RunView {
  ticket: string;
  /** waiting: a human is next. refused: the ticket can't move now, nothing was done. */
  state: 'running' | 'stopping' | 'stopped' | 'waiting' | 'done' | 'blocked' | 'refused' | 'failed';
  startedAt: string;
  endedAt: string | null;
  step: string | null;
  at: At | null;
  /** What it is doing within the step, and when it last said so. */
  now: string | null;
  heardAt: string;
  /** Warnings and errors it printed, newest last. */
  lines: string[];
  message: string | null;
}

export interface RunDeps {
  command: (ticket: string) => { cmd: string; args: string[] };
  /** Takes the factory's lock label off a ticket whose run was cut short. */
  release: (ticket: string) => Promise<void>;
  /** Called when a run ended, so the board is copied again at once. */
  ended: (run: RunView) => void;
}

export function realRunDeps(factory: string, ended: RunDeps['ended'] = () => {}): RunDeps {
  return {
    command: (ticket) => ({ cmd: process.execPath, args: [path.join(factory, 'scripts', 'factory', 'workflow.ts'), ticket, '--report'] }),
    release: async (ticket) => {
      await openTracker(factory).removeLabel(ticket, String(getPath(loadConfig(factory), 'lock_label') ?? 'claude-working'));
      unlock(factory, ticket);
    },
    ended,
  };
}

export const isLive = (r: RunView): boolean => r.state === 'running' || r.state === 'stopping';

export class RunService {
  /** The last run of each ticket since the UI started. */
  private readonly runs = new Map<string, RunView>();
  private child: ChildProcess | undefined;
  /** What the running program said it achieved; it counts once the program has ended. */
  private outcome: RunOutcome | undefined;
  private readonly factory: string;
  private readonly deps: RunDeps;

  constructor(factory: string, deps: RunDeps = realRunDeps(factory)) {
    this.factory = factory;
    this.deps = deps;
  }

  /** Newest first. */
  list(): RunView[] {
    return [...this.runs.values()].sort((a, b) => b.startedAt.localeCompare(a.startedAt));
  }

  start(wanted: string): RunView {
    const ticket = wanted.toUpperCase();
    try {
      checkTicket(readProject(this.factory), ticket);
    } catch (e) {
      throw new ChatError(400, (e as Error).message);
    }
    const busy = this.list().find(isLive);
    if (busy) throw new ChatError(409, `${busy.ticket} is running: one ticket at a time. Wait for it, or stop it`);
    if (runningTickets(this.factory).has(ticket)) throw new ChatError(409, `${ticket} is already being worked on, in a terminal`);

    const at = new Date().toISOString();
    const run: RunView = { ticket, state: 'running', startedAt: at, endedAt: null, step: null, at: null, now: null, heardAt: at, lines: [], message: null };
    this.runs.set(ticket, run);
    const { cmd, args } = this.deps.command(ticket);
    const child = spawn(cmd, args, { cwd: this.factory, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
    this.child = child;
    this.outcome = undefined;
    const hear = (line: string): void => this.hear(run, line);
    createInterface({ input: child.stdout }).on('line', hear);
    createInterface({ input: child.stderr }).on('line', hear);
    child.once('error', (e) => {
      if (child.pid === undefined) void this.end(run, null, e.message);
    });
    child.once('close', (_code, signal) => void this.end(run, signal));
    return run;
  }

  stop(wanted: string): RunView {
    const run = this.runs.get(wanted.toUpperCase());
    if (!run || !isLive(run)) throw new ChatError(409, `${wanted.toUpperCase()} is not running from this page. If it runs in a terminal, press Ctrl-C there`);
    if (run.state === 'running') {
      run.state = 'stopping';
      this.kill('SIGTERM');
      const child = this.child;
      setTimeout(() => child === this.child && this.kill('SIGKILL'), KILL_AFTER_MS).unref();
    }
    return run;
  }

  /** For when the UI itself ends. Returns the ticket that was cut short, if any. */
  close(): string | undefined {
    const run = this.list().find(isLive);
    if (run) this.kill('SIGTERM');
    return run?.ticket;
  }

  // ---- internals ------------------------------------------------------------------

  private kill(signal: NodeJS.Signals): void {
    const pid = this.child?.pid;
    if (pid === undefined) return;
    try {
      process.kill(-pid, signal);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ESRCH') throw e; // it ended by itself just now
    }
  }

  private hear(run: RunView, line: string): void {
    run.heardAt = new Date().toISOString();
    const r = parseReport(line);
    if (!r) return this.print(run, line);
    if ('outcome' in r) {
      this.outcome = r.outcome;
      return;
    }
    const m = r.progress;
    if (m.type === 'step') {
      if (m.label !== run.step) run.now = null;
      run.step = m.label;
      run.at = m.at ?? run.at;
    } else if (m.type === 'log') this.print(run, m.text);
    else if (m.type !== 'stop') run.now = m.text ? stripVTControlCharacters(m.text).slice(0, 300) : null;
  }

  private print(run: RunView, line: string): void {
    const text = stripVTControlCharacters(line).trim().slice(0, 1000);
    if (text) run.lines = [...run.lines, text].slice(-MAX_LINES);
  }

  private async end(run: RunView, signal: NodeJS.Signals | null, error?: string): Promise<void> {
    if (run.endedAt) return;
    if (signal || run.state === 'stopping') {
      // It could not clean up after itself. If this fails too, the next run on the ticket does it.
      await this.deps.release(run.ticket).catch((e: unknown) => this.print(run, `the lock label is still on the ticket: ${(e as Error).message}`));
    }
    if (run.state === 'stopping') {
      run.state = 'stopped';
      run.message = 'Stopped. What was finished is kept: start it again to continue.';
    } else if (this.outcome) {
      run.state = this.outcome.state;
      run.message = this.outcome.message;
    } else {
      run.state = 'failed';
      run.message = error ?? run.lines.at(-1) ?? (signal ? `it was ended by ${signal}` : 'it ended without saying why');
    }
    run.now = null;
    run.endedAt = new Date().toISOString();
    this.child = undefined;
    this.deps.ended(run);
  }
}

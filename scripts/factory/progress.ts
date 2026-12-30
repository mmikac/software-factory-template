// The progress line of the factory's slow commands (make graph, scan, pick, init, ...).
//
//   ⠹ [███░░░░░░░] 2/5  0:42  shop-api: code graph · indexing shop-api
//   ✓ shop-web: code graph 0:12
//
// It shows which step runs, how long already, and what it is doing. The bar moves only for
// steps that are really counted; there is no invented percentage. For an agent it also says
// how long nothing was heard, so a stuck run looks different from a slow one.
//
// The factory runs git, graphify and the repos' checks synchronously, which stops timers, so
// a worker thread draws the line. It goes to stderr: stdout stays for results. Without a
// terminal (CI, a pipe) each step is one plain line. A program that watches a run (the Factory
// UI) gets the same steps as JSON lines instead.

import { writeSync } from 'node:fs';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import type { Exec } from './graph.ts';

/** Step `n` of `of`, from 1. */
export interface At {
  n: number;
  of: number;
}
export interface Progress {
  /** Starts a step and finishes the one before. The same label again only moves the bar. */
  step(label: string, at?: At): void;
  /** What the step is doing now; empty clears it. */
  detail(text: string): void;
  /** A sign of life from an agent: like detail, and the time since the last one is shown. */
  activity(text: string): void;
  /** A line that stays. */
  log(line: string): void;
  /** Finishes the step and clears the line. Call it before printing anything else. */
  stop(ok?: boolean): void;
}

export type Message = { type: 'step'; label: string; at?: At; columns: number } | { type: 'detail' | 'activity' | 'log'; text: string } | { type: 'stop'; ok: boolean };

export const silent: Progress = { step: () => {}, detail: () => {}, activity: () => {}, log: () => {}, stop: () => {} };

/** How long to wait for the worker to clear the line; it only matters when it could not start. */
const STOP_MS = 2000;

/** How a watched run ended. refused: the ticket can't move now, and nothing was done. */
export interface RunOutcome {
  state: 'waiting' | 'done' | 'blocked' | 'refused' | 'failed';
  message: string;
}
export type Report = { progress: Message } | { outcome: RunOutcome };

/** Progress for a program: one JSON line each. The run goes on if nobody reads them any more. */
export function reportTo(fd: number): { progress: Progress; outcome: (o: RunOutcome) => void } {
  const send = (r: Report): void => {
    try {
      writeSync(fd, `${JSON.stringify(r)}\n`);
    } catch {
      // Losing the display must not cost the work.
    }
  };
  const text = (type: 'detail' | 'activity' | 'log') => (t: string) => send({ progress: { type, text: t } });
  return {
    progress: { step: (label, at) => send({ progress: { type: 'step', label, ...(at && { at }), columns: 0 } }), detail: text('detail'), activity: text('activity'), log: text('log'), stop: (ok = true) => send({ progress: { type: 'stop', ok } }) },
    outcome: (outcome) => send({ outcome }),
  };
}

/** Undefined for a line that something else printed. */
export function parseReport(line: string): Report | undefined {
  if (!line.startsWith('{"progress":{') && !line.startsWith('{"outcome":{')) return undefined;
  try {
    return JSON.parse(line) as Report;
  } catch {
    return undefined; // cut off: shown as plain text
  }
}

export function createProgress(opts: { fd?: number; animate?: boolean; columns?: number } = {}): Progress {
  const fd = opts.fd ?? process.stderr.fd;
  return (opts.animate ?? (process.stderr.isTTY && process.env.TERM !== 'dumb' && !process.env.CI)) ? animated(fd, opts.columns) : plain(fd);
}

function plain(fd: number): Progress {
  let current = '';
  const print = (line: string): void => void writeSync(fd, `${line}\n`);
  return {
    ...silent,
    step: (label, at) => {
      if (label !== current) print(at ? `[${at.n}/${at.of}] ${label}` : label);
      current = label;
    },
    log: print,
    stop: () => {
      current = '';
    },
  };
}

function animated(fd: number, columns?: number): Progress {
  const stopped = new Int32Array(new SharedArrayBuffer(4));
  let worker: Worker | undefined;
  const send = (m: Message): void => {
    if (!worker) {
      worker = new Worker(new URL('./progress-worker.ts', import.meta.url), { workerData: { fd, stopped } });
      worker.unref();
      worker.on('error', () => {}); // only the drawing is lost; the command itself goes on
    }
    worker.postMessage(m);
  };
  return {
    step: (label, at) => send({ type: 'step', label, at, columns: columns ?? process.stderr.columns ?? 80 }),
    detail: (text) => send({ type: 'detail', text }),
    activity: (text) => send({ type: 'activity', text }),
    log: (text) => send({ type: 'log', text }),
    stop: (ok = true) => {
      if (!worker) return;
      const before = Atomics.load(stopped, 0);
      send({ type: 'stop', ok });
      Atomics.wait(stopped, 0, before, STOP_MS);
    },
  };
}

/** Runs `f` as a command's work: the line is always gone before the command prints its result. */
export async function withProgress<T>(f: (p: Progress) => T | Promise<T>, p = createProgress()): Promise<T> {
  try {
    const r = await f(p);
    p.stop();
    return r;
  } catch (e) {
    p.stop(false);
    throw e;
  }
}

/** The commands that can take a while, in words. The others are too quick to show. */
function describe(cmd: string, args: string[], cwd: string): string | undefined {
  const here = path.basename(cwd);
  if (cmd === 'gh') return 'asking GitHub';
  if (cmd === 'graphify' && args[0] === 'update') return `indexing ${path.basename(args[1] ?? cwd)}`;
  if (cmd === 'graphify' && args[0] === 'merge-graphs') return 'joining the graphs';
  if (cmd === 'git' && ['clone', 'fetch', 'push'].includes(args[0])) return `${args[0]}ing ${args[0] === 'clone' ? path.basename(args.at(-1) ?? '') : here}`.replace('cloneing', 'cloning');
  if (['make', 'pnpm', 'npm', 'yarn', 'gitleaks'].includes(cmd)) return `${here}: ${[cmd, args[0]].filter(Boolean).join(' ')}`;
  return undefined;
}

export function watchExec(exec: Exec, p: Progress): Exec {
  return (cmd, args, cwd) => {
    const what = describe(cmd, args, cwd);
    if (what) p.detail(what);
    try {
      return exec(cmd, args, cwd);
    } finally {
      if (what) p.detail('');
    }
  };
}

export function watchShell<R>(shell: (command: string, cwd: string) => R, p: Progress): (command: string, cwd: string) => R {
  return (command, cwd) => {
    p.detail(`${path.basename(cwd)}: ${command}`);
    try {
      return shell(command, cwd);
    } finally {
      p.detail('');
    }
  };
}

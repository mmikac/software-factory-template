// Draws the progress line for progress.ts, in its own thread: the main one is often blocked.
// It writes to the terminal directly, because a worker's own stderr goes through the main thread.

import { writeSync } from 'node:fs';
import { parentPort, workerData } from 'node:worker_threads';
import type { At, Message } from './progress.ts';

const { fd, stopped } = workerData as { fd: number; stopped: Int32Array };
const FRAMES = '⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏';
const TICK_MS = 120;
const QUIET_MS = 30_000;
const BAR = 10;

let step: { label: string; at?: At; since: number } | undefined;
let doing = '';
/** When an agent was last heard; undefined while no agent runs. */
let heard: number | undefined;
let columns = 80;
let frame = 0;
let timer: NodeJS.Timeout | undefined;

/** One line without control characters: file names and agents' words are not trusted. */
const clean = (s: string): string => s.replace(/[\p{Cc}\p{Cf}\u2028\u2029]+/gu, ' ');
const CLEAR = '\r\u001b[K';

function time(ms: number): string {
  const s = Math.floor(ms / 1000);
  const mmss = `${Math.floor(s / 60) % 60}:${String(s % 60).padStart(2, '0')}`;
  return s < 3600 ? mmss : `${Math.floor(s / 3600)}:${mmss.padStart(5, '0')}`;
}

function draw(): void {
  if (!step) return;
  const now = Date.now();
  const { at } = step;
  const full = at ? Math.round(((at.n - 1) / at.of) * BAR) : 0;
  const bar = at ? `[${'█'.repeat(full)}${'░'.repeat(BAR - full)}] ${at.n}/${at.of}  ` : '';
  const quiet = heard !== undefined && now - heard > QUIET_MS ? ` · nothing new for ${time(now - heard)}` : '';
  const line = `${FRAMES[frame++ % FRAMES.length]} ${bar}${time(now - step.since)}  ${step.label}${quiet}${doing ? ` · ${doing}` : ''}`;
  writeSync(fd, CLEAR + line.slice(0, Math.max(10, columns - 1)));
}

function finish(ok: boolean): void {
  if (step) writeSync(fd, `${CLEAR}${ok ? '✓' : '✗'} ${step.label} ${time(Date.now() - step.since)}\n`);
  step = undefined;
  doing = '';
  heard = undefined;
}

parentPort?.on('message', (m: Message) => {
  if (m.type === 'step') {
    const label = clean(m.label);
    if (step?.label === label) step.at = m.at;
    else {
      finish(true);
      step = { label, at: m.at, since: Date.now() };
    }
    columns = m.columns;
    timer ??= setInterval(draw, TICK_MS);
  } else if (m.type === 'log') {
    writeSync(fd, `${step ? CLEAR : ''}${clean(m.text)}\n`);
  } else if (m.type === 'stop') {
    clearInterval(timer);
    timer = undefined;
    finish(m.ok);
    Atomics.add(stopped, 0, 1);
    Atomics.notify(stopped, 0);
    return;
  } else {
    doing = clean(m.text);
    heard = m.type === 'activity' ? Date.now() : undefined;
  }
  draw();
});

// Autopilot (docs/adr/0019): starts the next step of your tickets by itself, one at a time,
// through the same RunService as the buttons on the page. It plans new tickets and builds
// approved plans; approving a plan and merging stay with you.
//
// It only acts right after the board was copied, so it never decides on old data, and the run
// it starts reads the ticket again. What keeps it from spending tokens for nothing:
//   - it is off when the UI starts, and Stop on a run turns it off too;
//   - it plans no further ticket while enough of them wait for you (autopilot.max_waiting);
//   - a ticket is taken again only once its status changed since its last run, or you start it;
//   - two failures in a row turn it off: then it is not the ticket (no login, no network).

import { getPath, loadConfig } from '../../../scripts/factory/config.ts';
import { hasProject, NOT_SET_UP } from '../../../scripts/factory/project.ts';
import { freeTickets, mayCode, queue } from '../../../scripts/factory/queue.ts';
import { runningTickets } from '../../../scripts/factory/store.ts';
import { readBoard } from '../../../scripts/factory/sync.ts';
import { ChatError } from './chat.ts';
import { collect, type TicketView } from './data.ts';
import { isLive, type RunService, type RunView } from './runs.ts';

const MAX_FAILURES = 2;

export interface AutopilotView {
  on: boolean;
  /** What it is doing or waiting for; when off, why it turned itself off (empty: you did). */
  note: string;
}

export class Autopilot {
  private on = false;
  private note = '';
  private failures = 0;
  /** Runs that no longer hold their ticket back: its status has changed since. */
  private readonly freed = new Set<string>();
  /** The status each ended run left its ticket in, from the first copy of the board after it. */
  private readonly leftIn = new Map<string, string>();
  /** Every ticket's status when nothing was running last, so before the latest run. */
  private before = new Map<string, string>();
  private readonly factory: string;
  private readonly runs: RunService;
  /** Has the board copied again now; tick() follows. */
  private readonly wake: () => void;

  constructor(factory: string, runs: RunService, wake: () => void = () => {}) {
    this.factory = factory;
    this.runs = runs;
    this.wake = wake;
  }

  view(): AutopilotView {
    return { on: this.on, note: this.note };
  }

  set(on: unknown): AutopilotView {
    if (typeof on !== 'boolean') throw new ChatError(400, 'expected { "on": true } or { "on": false }');
    if (on && !hasProject(this.factory)) throw new ChatError(400, NOT_SET_UP);
    if (on && !this.on) {
      this.wake();
      this.on = true;
      this.failures = 0;
      this.before.clear();
      this.note = 'Looking at the board…';
      // You turned it on after whatever went wrong; only what you stopped yourself stays stopped.
      for (const r of this.runs.list()) if (r.state !== 'stopped') this.freed.add(key(r));
    } else if (!on) this.off('');
    return this.view();
  }

  /** Call when a run ended, whoever started it. */
  ended(run: RunView): void {
    if (!this.on) return;
    if (run.state === 'stopped') return this.off(`Autopilot is off, because you stopped ${run.ticket}.`);
    if (run.state === 'failed') this.failures++;
    else if (run.state !== 'refused') this.failures = 0;
    this.note = 'Looking at the board…';
    if (this.failures >= MAX_FAILURES) this.off(`Autopilot turned itself off: ${this.failures} runs in a row failed. The last one, ${run.ticket}: ${run.message ?? 'no reason given'}`);
  }

  /** Call after each copy of the board. Starts at most one run. */
  tick(copied: boolean): void {
    if (!this.on) return;
    try {
      this.note = copied ? this.next() : 'Waiting: the board could not be copied.';
    } catch (e) {
      this.note = `Waiting: ${(e as Error).message}`; // e.g. project.yaml is being edited; the next copy tries again
    }
  }

  // ---- internals ------------------------------------------------------------------

  private off(note: string): void {
    this.on = false;
    this.note = note;
  }

  private next(): string {
    const running = this.runs.list().find(isLive)?.ticket;
    if (running) return `Working on ${running}.`;
    const [elsewhere] = runningTickets(this.factory);
    if (elsewhere) return `Waiting: ${elsewhere} is running in a terminal.`;

    const config = loadConfig(this.factory);
    const max = Number(getPath(config, 'autopilot.max_waiting') ?? 3);
    const { tickets } = collect(this.factory);
    const views = new Map(tickets.map((t) => [t.id, t]));
    this.release(views);

    const board = readBoard(this.factory);
    // First finish what was started: a build that was cut short, then the usual order.
    const started = freeTickets(this.factory, config, board).filter((t) => t.status === 'in_progress' && mayCode(config, t));
    const ready = [...started, ...queue(this.factory, config, board)].map((t) => views.get(t.id)).filter((v) => !!v?.next.run) as TicketView[];
    const held = ready.filter((v) => this.held(v.id));
    const waiting = tickets.filter((t) => t.state === 'waiting' && t.stage === 'approve').length;
    const isNew = new Set(board.filter((t) => t.status === 'todo').map((t) => t.id));
    const full = waiting >= max;
    const go = ready.find((v) => !held.includes(v) && !(full && isNew.has(v.id)));
    if (go) {
      this.runs.start(go.id);
      return `Working on ${go.id}.`;
    }
    const left = held.map((v) => v.id);
    return [
      full && ready.some((v) => isNew.has(v.id)) ? `${waiting} tickets wait for your answer or approval, so it plans no more until you have handled one.` : left.length ? '' : 'Nothing to do now. It looks again each time the board is copied.',
      left.length ? `Left alone until their status changes or you start them: ${left.join(', ')}.` : '',
    ]
      .filter(Boolean)
      .join(' ');
  }

  /** Finds the runs whose ticket has moved on. A slow tracker shows an old status for a while: that is no change. */
  private release(views: Map<string, TicketView>): void {
    const status = (id: string): string => views.get(id)?.boardStatus ?? '';
    for (const r of this.runs.list()) {
      const k = key(r);
      const now = status(r.ticket);
      const moved = this.leftIn.has(k) ? this.leftIn.get(k) !== now : (r.state === 'waiting' || r.state === 'done') && this.before.has(r.ticket) && this.before.get(r.ticket) !== now;
      if (moved || !views.get(r.ticket)?.next.run) this.freed.add(k);
      else if (!this.leftIn.has(k)) this.leftIn.set(k, now);
    }
    this.before = new Map([...views.keys()].map((id) => [id, status(id)]));
  }

  private held(ticket: string): boolean {
    const r = this.runs.list().find((x) => x.ticket === ticket);
    return !!r && !this.freed.has(key(r));
  }
}

const key = (r: RunView): string => `${r.ticket} ${r.startedAt}`;

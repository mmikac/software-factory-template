// Tests for autopilot (autopilot.ts): which ticket it starts, and what keeps it from starting one.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { openThread, writeThread } from '../../../scripts/factory/chat.ts';
import { recordEvent, type Step } from '../../../scripts/factory/events.ts';
import { lock, openStore } from '../../../scripts/factory/store.ts';
import type { FactoryStatus } from '../../../scripts/factory/tracker/adapter.ts';
import { Autopilot } from './autopilot.ts';
import { RunService, type RunView } from './runs.ts';
import { handler } from './server.ts';

const NAMES: Partial<Record<FactoryStatus, string>> = { todo: 'Todo', needs_input: 'Needs input', plan_review: 'Plan review', ready_for_dev: 'Ready for dev', in_progress: 'In progress', in_review: 'In review' };

/** Runs that are only noted down; a test ends them as it likes. */
class FakeRuns extends RunService {
  readonly all: RunView[] = [];
  override list(): RunView[] {
    return [...this.all].reverse();
  }
  override start(ticket: string): RunView {
    const at = new Date(Date.now() + this.all.length).toISOString();
    const run: RunView = { ticket, state: 'running', startedAt: at, endedAt: null, step: null, at: null, now: null, heardAt: at, lines: [], message: null };
    // Like the real one, it remembers only the last run of a ticket.
    const before = this.all.findIndex((r) => r.ticket === ticket);
    if (before >= 0) this.all.splice(before, 1);
    this.all.push(run);
    return run;
  }
}

function world(settings = '') {
  const f = mkdtempSync(path.join(tmpdir(), 'pilot-'));
  writeFileSync(path.join(f, 'factory.config.yaml'), 'autopilot: { max_waiting: 2 }\n');
  writeFileSync(path.join(f, 'project.yaml'), `name: shop\ntracker: linear\nboard: { team: SHOP }\nkeys: [SHOP]\nrepos: []\n${settings}`);
  const runs = new FakeRuns(f);
  let woken = 0;
  const pilot = new Autopilot(f, runs, () => void woken++);
  const db = openStore(f);
  /** Puts a ticket on the board, or moves it; `step` is what the factory did last on it. */
  const put = (n: number, status: FactoryStatus, more: { step?: Step; scope?: string; labels?: string[] } = {}): void => {
    const id = `SHOP-${n}`;
    db.prepare('INSERT INTO tickets (id, title, url, status, status_name, scope, labels, updated_at, synced_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (id) DO UPDATE SET status = excluded.status, status_name = excluded.status_name, labels = excluded.labels').run(id, id, '', status, NAMES[status] ?? status, more.scope ?? 'active', JSON.stringify(more.labels ?? []), new Date().toISOString(), '');
    if (more.step) recordEvent(f, { ticket: id, step: more.step });
  };
  const end = (state: RunView['state']): void => {
    const run = runs.all.at(-1)!;
    Object.assign(run, { state, message: `it ${state}`, endedAt: new Date().toISOString() });
    pilot.ended(run);
  };
  const tick = (): string | null => {
    const before = runs.all.at(-1);
    pilot.tick(true);
    const now = runs.all.at(-1);
    return now && now !== before ? now.ticket : null;
  };
  return { f, runs, pilot, put, end, tick, woken: () => woken };
}

test('it is off until you turn it on, and then looks at a fresh copy of the board', () => {
  const w = world();
  w.put(1, 'todo');
  assert.deepEqual([w.pilot.view(), w.tick()], [{ on: false, note: '' }, null]);
  assert.throws(() => w.pilot.set('yes'), /expected/);
  assert.deepEqual([w.pilot.set(true).on, w.woken(), w.runs.all.length], [true, 1, 0], 'nothing starts from the old copy');
  w.pilot.tick(false);
  assert.match(w.pilot.view().note, /could not be copied/);
  assert.equal(w.tick(), 'SHOP-1');
  assert.match(w.pilot.view().note, /Working on SHOP-1/);
  w.put(2, 'todo');
  assert.equal(w.tick(), null, 'one at a time');
  assert.deepEqual(w.pilot.set(false), { on: false, note: '' });
  w.end('waiting');
  assert.equal(w.tick(), null);
});

test('it finishes started work first, then approved plans, answered questions and new tickets', () => {
  const w = world();
  w.put(1, 'todo');
  w.put(2, 'needs_input', { step: 'needs-input' });
  openThread(w.f, 'SHOP-2', ['Which fields?']);
  w.put(3, 'ready_for_dev', { step: 'plan-review' });
  w.put(4, 'in_progress', { step: 'code' });
  w.put(5, 'in_review', { step: 'in-review' });
  w.pilot.set(true);
  const went: (string | null)[] = [];
  const next = (n: number, status: FactoryStatus, step: Step): void => {
    went.push(w.tick());
    w.put(n, status, { step });
    w.end('waiting');
  };
  next(4, 'in_review', 'in-review');
  next(3, 'in_review', 'in-review');
  const thread = openThread(w.f, 'SHOP-2', ['Which fields?']);
  writeThread(w.f, { ...thread, status: 'resolved', summary: 'All fields' });
  next(2, 'plan_review', 'plan-review');
  next(1, 'plan_review', 'plan-review');
  assert.deepEqual([...went, w.tick()], ['SHOP-4', 'SHOP-3', 'SHOP-2', 'SHOP-1', null]);
});

test('it leaves your own work, blocked tickets and backlog builds alone', () => {
  const w = world();
  w.put(1, 'ready_for_dev'); // no plan of the factory
  w.put(2, 'in_progress');
  w.put(3, 'ready_for_dev', { step: 'plan-review', scope: 'backlog' });
  w.put(4, 'todo', { labels: ['claude-blocked'] });
  w.put(5, 'todo', { labels: ['claude-working'] });
  w.pilot.set(true);
  assert.equal(w.tick(), null);
  assert.match(w.pilot.view().note, /Nothing to do now/);
  lock(w.f, 'SHOP-5', 2 ** 22 + 1); // a run that died here left the label behind
  assert.equal(w.tick(), 'SHOP-5');
});

test('it plans no more while enough tickets wait for you, but still builds', () => {
  const w = world();
  w.put(1, 'plan_review', { step: 'plan-review' });
  w.put(2, 'needs_input', { step: 'needs-input' });
  w.put(3, 'todo');
  w.pilot.set(true);
  assert.equal(w.tick(), null);
  assert.match(w.pilot.view().note, /2 tickets wait for your answer or approval/);
  w.put(1, 'ready_for_dev');
  assert.equal(w.tick(), 'SHOP-1', 'the approved plan');
  w.end('waiting');
  w.put(1, 'in_review', { step: 'in-review' });
  assert.equal(w.tick(), 'SHOP-3', 'and one place is free again');
});

test('a ticket is not started again until its status changed', () => {
  const w = world();
  w.put(1, 'todo');
  w.pilot.set(true);
  assert.equal(w.tick(), 'SHOP-1');
  w.end('refused');
  assert.equal(w.tick(), null);
  assert.match(w.pilot.view().note, /Left alone until their status changes or you start them: SHOP-1/);
  w.put(1, 'plan_review', { step: 'plan-review' });
  assert.equal(w.tick(), null);
  w.put(1, 'todo');
  assert.equal(w.tick(), 'SHOP-1', 'you sent the plan back');
  w.end('waiting');
  assert.equal(w.tick(), null, 'the copy of the board is behind, or something moved it back at once');
  assert.equal(w.tick(), null);
  w.put(1, 'ready_for_dev', { step: 'plan-review' });
  assert.equal(w.tick(), 'SHOP-1', 'approved between two copies of the board');
  w.put(1, 'in_progress', { step: 'code' });
  w.end('refused'); // e.g. CI takes longer than the factory waits
  assert.deepEqual([w.tick(), w.tick()], [null, null], 'no endless loop');
});

test('a ticket the circuit breaker stopped goes on once you moved it back', () => {
  const w = world();
  w.put(1, 'needs_input', { step: 'blocked' });
  w.pilot.set(true);
  assert.equal(w.tick(), null);
  w.put(1, 'ready_for_dev');
  assert.equal(w.tick(), 'SHOP-1');
});

test('Stop turns it off, and what you stopped stays stopped', () => {
  const w = world();
  w.put(1, 'todo');
  w.put(2, 'todo');
  w.pilot.set(true);
  w.tick();
  w.end('stopped');
  assert.deepEqual([w.pilot.view().on, w.tick()], [false, null]);
  assert.match(w.pilot.view().note, /because you stopped SHOP-1/);
  w.pilot.set(true);
  assert.equal(w.tick(), 'SHOP-2');
});

test('one failure is the ticket\'s problem, two in a row are not', () => {
  const w = world();
  for (const n of [1, 2, 3, 4]) w.put(n, 'todo');
  w.pilot.set(true);
  assert.equal(w.tick(), 'SHOP-1');
  w.end('failed');
  assert.equal(w.tick(), 'SHOP-2');
  w.put(2, 'plan_review', { step: 'plan-review' });
  w.end('waiting');
  assert.equal(w.tick(), 'SHOP-3');
  w.end('failed');
  assert.equal(w.pilot.view().on, true);
  assert.equal(w.tick(), 'SHOP-4');
  w.end('failed');
  assert.deepEqual([w.pilot.view().on, w.tick()], [false, null]);
  assert.match(w.pilot.view().note, /2 runs in a row failed.*SHOP-4: it failed/);
  w.pilot.set(true);
  assert.equal(w.tick(), 'SHOP-1', 'after a fix it tries them again');
});

test('it waits for a run in a terminal, and survives a broken project.yaml', () => {
  const w = world();
  w.put(1, 'todo');
  w.pilot.set(true);
  lock(w.f, 'SHOP-9');
  assert.equal(w.tick(), null);
  assert.match(w.pilot.view().note, /SHOP-9 is running in a terminal/);
  openStore(w.f).exec('DELETE FROM locks');
  writeFileSync(path.join(w.f, 'project.yaml'), 'name: [');
  assert.equal(w.tick(), null);
  assert.match(w.pilot.view().note, /Waiting: .*project\.yaml/);
  assert.equal(w.pilot.view().on, true);
});

test('its switch has the same protection as the other writes', async (t: TestContext) => {
  const w = world();
  let port = 0;
  const server = createServer((req, res) => void handler(w.f, port, { runs: w.runs, autopilot: w.pilot, token: 'tok' })(req, res));
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  t.after(() => server.close());
  port = (server.address() as AddressInfo).port;
  const url = `http://127.0.0.1:${port}`;
  const post = (body: unknown, headers: Record<string, string> = {}) => fetch(`${url}/api/autopilot`, { method: 'POST', headers: { 'content-type': 'application/json', origin: url, 'x-factory-token': 'tok', ...headers }, body: JSON.stringify(body) });
  assert.equal((await post({ on: true }, { origin: 'https://evil.example' })).status, 403);
  assert.equal((await post({ on: true }, { 'x-factory-token': 'x' })).status, 403);
  assert.equal((await post({ on: 'true' })).status, 400);
  assert.deepEqual(await (await fetch(`${url}/api/autopilot`)).json(), { on: false, note: '' });
  assert.equal(((await (await post({ on: true })).json()) as { on: boolean }).on, true);
});

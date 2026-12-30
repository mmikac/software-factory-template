// Tests for the Factory UI's data (data.ts) and server guards (server.ts).
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createServer, request, type Server } from 'node:http';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createStore } from '../../../scripts/factory/budget.ts';
import type { Step } from '../../../scripts/factory/events.ts';
import { openThread, writeThread } from '../../../scripts/factory/chat.ts';
import { lock, openStore } from '../../../scripts/factory/store.ts';
import { noteSync } from '../../../scripts/factory/sync.ts';
import { collect, STAGES } from './data.ts';
import { handler } from './server.ts';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

const NOW = new Date('2026-03-10T12:00:00Z');
const hoursAgo = (h: number) => new Date(NOW.getTime() - h * 3_600_000).toISOString();
let hub = '';
let prevWs: string | undefined;

before(() => {
  hub = mkdtempSync(path.join(tmpdir(), 'ui-hub-'));
  prevWs = process.env.FACTORY_WORKSPACE;
  process.env.FACTORY_WORKSPACE = path.join(hub, '..', `${path.basename(hub)}-ws`);
  writeFileSync(path.join(hub, 'factory.config.yaml'), 'budgets:\n  max_tokens_per_ticket: 1000\n  max_fix_rounds: 3\n');
  writeFileSync(
    path.join(hub, 'project.yaml'),
    'name: shop\ntracker: linear\nboard: { team: SHOP }\nkeys: [SHOP]\nrepos:\n  - { name: api, owner: acme, repo: shop-api, url: https://github.com/acme/shop-api.git, role: api }\n',
  );
  const f = path.join(hub, '.factory');
  const db = openStore(hub);
  const event = (h: number, ticket: string, step: Step, more: { title?: string; url?: string } = {}) => db.prepare('INSERT INTO events (at, ticket, step, title, url) VALUES (?, ?, ?, ?, ?)').run(hoursAgo(h), ticket, step, more.title ?? null, more.url ?? null);
  event(5, 'SHOP-1', 'triage', { title: 'Notes <b>bold</b>', url: 'https://linear.app/a/SHOP-1' });
  event(1, 'SHOP-1', 'code');
  event(2, 'SHOP-2', 'plan-review', { url: 'javascript:alert(1)' });
  event(80, 'SHOP-3', 'review');
  event(1, 'SHOP-4', 'in-review');
  event(3, 'SHOP-5', 'plan-review');
  event(3, 'SHOP-6', 'code');
  event(1, 'OPS-1', 'code');
  lock(hub, 'SHOP-1');
  const board = db.prepare('INSERT INTO tickets (id, title, url, status, status_name, scope, labels, updated_at, synced_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)');
  board.run('SHOP-5', 'Approved', 'https://linear.app/a/SHOP-5', 'ready_for_dev', 'Ready for dev', 'active', '[]', hoursAgo(1), hoursAgo(0));
  board.run('SHOP-7', 'New one', 'https://linear.app/a/SHOP-7', 'todo', 'Todo', 'active', '[]', hoursAgo(1), hoursAgo(0));
  board.run('SHOP-8', 'By hand', 'https://linear.app/a/SHOP-8', 'in_progress', 'In progress', 'active', '[]', hoursAgo(900), hoursAgo(0));
  board.run('SHOP-9', 'Unmapped', 'https://linear.app/a/SHOP-9', null, 'To Do', 'active', '[]', hoursAgo(1), hoursAgo(0));
  db.prepare('INSERT INTO prs (ticket, repo, url, state, checks, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run('SHOP-4', 'api', 'https://github.com/acme/shop-api/pull/9', 'open', 'passed', hoursAgo(1));
  noteSync(hub, '', NOW);
  const none = { fixRounds: 0, tokens: 300, turns: 1, runs: [], blocked: false, blockedReason: null };
  const model = (input: number, output: number, cacheWrite: number, cacheRead: number, costUsd: number) => ({ input, output, cacheWrite, cacheRead, costUsd });
  const store = createStore(hub);
  store.write('SHOP-1', { ticket: 'SHOP-1', ...none }, { at: hoursAgo(1), step: 'code', tokens: 300, costUsd: 1.25, durationMs: 30 * 60_000, models: { 'claude-sonnet': model(200, 50, 10, 900, 1), 'claude-haiku': model(30, 10, 0, 0, 0.25) } });
  store.write('OPS-1', { ticket: 'OPS-1', ...none }, { at: hoursAgo(1), step: 'code', tokens: 999, costUsd: 9, models: { x: model(999, 0, 0, 0, 9) } });
  store.write('SHOP-3', { ticket: 'SHOP-3', ...none, fixRounds: 3, blocked: true, blockedReason: 'fix rounds exhausted' }, { at: hoursAgo(80), step: 'fix-round', reason: 'lint' });
  mkdirSync(path.join(f, 'evidence', 'SHOP-4'), { recursive: true });
  writeFileSync(path.join(f, 'evidence', 'SHOP-4', 'security.md'), '**Security checks**: pass\n');
});

after(() => {
  if (prevWs === undefined) delete process.env.FACTORY_WORKSPACE;
  else process.env.FACTORY_WORKSPACE = prevWs;
});

test('collect places each ticket of this board on the floor by its latest step', () => {
  const s = collect(hub, NOW);
  assert.deepEqual(s.project, { name: 'shop', tracker: 'linear', board: 'Linear SHOP', repos: [{ name: 'api', url: 'https://github.com/acme/shop-api', role: 'api' }] });
  const t = Object.fromEntries(s.tickets.map((x) => [x.id, x]));
  assert.deepEqual(Object.keys(t).sort(), ['SHOP-1', 'SHOP-2', 'SHOP-3', 'SHOP-4', 'SHOP-5', 'SHOP-6', 'SHOP-7', 'SHOP-8', 'SHOP-9']);
  assert.deepEqual([t['SHOP-8'].stage, t['SHOP-8'].state, t['SHOP-8'].stale], [null, 'idle', false], 'your own work is listed, not called stuck');
  assert.deepEqual([t['SHOP-9'].state, t['SHOP-9'].boardStatus], ['idle', 'To Do']);
  assert.deepEqual(s.tickets.slice(-2).map((x) => x.id), ['SHOP-9', 'SHOP-8'], 'after the tickets in the factory');
  assert.deepEqual([t['SHOP-1'].stage, t['SHOP-1'].state, t['SHOP-1'].title], ['build', 'working', 'Notes <b>bold</b>']);
  assert.deepEqual([t['SHOP-2'].stage, t['SHOP-2'].state, t['SHOP-2'].url], ['approve', 'waiting', null]);
  assert.deepEqual([t['SHOP-3'].state, t['SHOP-3'].stale, t['SHOP-3'].budget.reason], ['blocked', true, 'fix rounds exhausted']);
  assert.deepEqual([t['SHOP-4'].stage, t['SHOP-4'].repos], ['merge', [{ name: 'api', branch: null, pr: 'https://github.com/acme/shop-api/pull/9', prState: 'open', checks: 'passed' }]]);
  assert.deepEqual([t['SHOP-5'].stage, t['SHOP-5'].state], ['build', 'queued'], 'approved on the board since');
  assert.deepEqual([t['SHOP-6'].stage, t['SHOP-6'].state], ['build', 'stopped'], 'no live run holds its lock');
  assert.deepEqual([t['SHOP-7'].stage, t['SHOP-7'].state, t['SHOP-7'].title], ['intake', 'queued', 'New one']);
  assert.deepEqual(s.sync, { at: NOW.toISOString(), error: null });
  assert.equal(t['SHOP-4'].evidence.security, '**Security checks**: pass\n');
  const stage = Object.fromEntries(s.stages.map((x) => [x.id, x]));
  assert.deepEqual(s.stages.map((x) => x.id), STAGES.map((x) => x.id));
  assert.deepEqual([stage.build.count, stage.build.active, stage.quality.count, stage.quality.failed, stage.approve.count], [3, true, 0, true, 1]);
  assert.deepEqual(s.attention, { waiting: ['SHOP-4', 'SHOP-2'], failed: ['SHOP-3'], stale: [] });
});

test('what a run would do next follows the board, and says what a person does otherwise', () => {
  const f = mkdtempSync(path.join(tmpdir(), 'ui-next-'));
  writeFileSync(path.join(f, 'factory.config.yaml'), 'statuses: { todo: To Do, ready_for_dev: Ready }\n');
  writeFileSync(path.join(f, 'project.yaml'), 'name: shop\ntracker: linear\nboard: { team: SHOP }\nkeys: [SHOP]\nrepos: []\n');
  const db = openStore(f);
  const links = JSON.stringify([{ kind: 'blocked_by', label: 'is blocked by', id: 'SHOP-9', title: 'x', url: 'javascript:alert(1)', statusName: 'Todo', done: false }]);
  const add = (id: string, status: string | null, step?: Step) => {
    db.prepare('INSERT INTO tickets (id, title, url, status, status_name, scope, labels, updated_at, synced_at, links) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run(id, id, 'https://x.dev', status, status ?? 'Open', 'active', '[]', hoursAgo(1), hoursAgo(0), links);
    if (step) db.prepare('INSERT INTO events (at, ticket, step) VALUES (?, ?, ?)').run(hoursAgo(1), id, step);
  };
  add('SHOP-1', 'todo');
  add('SHOP-2', 'needs_input', 'needs-input');
  add('SHOP-3', 'needs_input', 'needs-input');
  add('SHOP-4', 'plan_review', 'plan-review');
  add('SHOP-5', 'ready_for_dev', 'plan-review');
  add('SHOP-6', 'ready_for_dev');
  add('SHOP-7', 'in_progress', 'code');
  add('SHOP-8', 'in_review', 'in-review');
  add('SHOP-9', null);
  openThread(f, 'SHOP-2', ['q']);
  writeThread(f, { ...openThread(f, 'SHOP-3', ['q']), status: 'resolved', summary: 's' });
  const s = collect(f, NOW);
  const next = Object.fromEntries(s.tickets.map((x) => [x.id, x.next]));
  assert.deepEqual(Object.fromEntries(Object.entries(next).sort().map(([id, n]) => [id, n.run])), { 'SHOP-1': 'Plan it', 'SHOP-2': null, 'SHOP-3': 'Write the plan', 'SHOP-4': null, 'SHOP-5': 'Build it', 'SHOP-6': null, 'SHOP-7': 'Continue', 'SHOP-8': 'Check the PRs', 'SHOP-9': null });
  assert.match(next['SHOP-4'].hint, /move the ticket to 'Ready'.*move it to 'To Do'/, 'the names on this board');
  assert.match(next['SHOP-6'].hint, /no plan/);
  assert.match(next['SHOP-9'].hint, /does not know the status 'Open'/);
  assert.equal(s.tickets[0].links[0].url, '', 'only http links reach the page');
  assert.equal(s.tree[0].id, 'SHOP-9', 'it blocks the others');
});

test("collect sums usage for this board's tickets only", () => {
  const u = collect(hub, NOW).usage;
  assert.deepEqual(u.totals, { runs: 1, input: 230, output: 60, cacheRead: 900, cacheWrite: 10, costUsd: 1.25, firstPassRate: 100 });
  assert.deepEqual(u.byModel.map((m) => m.model), ['claude-sonnet', 'claude-haiku']);
  assert.deepEqual(u.byStep, [{ step: 'code', runs: 1, minutes: 30, tokens: 300, costUsd: 1.25 }]);
  assert.equal(u.byDay.length, 14);
  assert.equal(u.byDay[13].day, '2026-03-10');
  assert.deepEqual(u.byDay[13], { day: '2026-03-10', input: 230, output: 60, costUsd: 1.25 });
  assert.equal(u.byDay[0].input, 0);
});

test('collect before make init is empty, not an error', () => {
  const empty = mkdtempSync(path.join(tmpdir(), 'ui-empty-'));
  const s = collect(empty, NOW);
  assert.deepEqual([s.project, s.tickets.length], [null, 0]);
});

// ---- server -------------------------------------------------------------------------
let server: Server;
let port = 0;
before(async () => {
  // Build the client the way make ui-build does, into this test's own folder.
  const out = mkdtempSync(path.join(tmpdir(), 'factory-ui-build-'));
  const tsc = spawnSync(path.join(root, 'node_modules', '.bin', 'tsc'), ['-p', path.join(root, 'tools/factory-ui/tsconfig.json'), '--noEmit', 'false', '--outDir', out], { encoding: 'utf8' });
  assert.equal(tsc.status, 0, tsc.stdout + tsc.stderr);
  server = createServer((req, res) => handler(hub, port, { clientFile: path.join(out, 'app.js'), token: 'test-token' })(req, res));
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  port = (server.address() as AddressInfo).port;
});
after(() => server.close());

const get = (p: string, init: RequestInit = {}) => fetch(`http://127.0.0.1:${port}${p}`, init);
/** fetch can't set Host; node:http can. */
const status = (p: string, host: string, method = 'GET') =>
  new Promise<number>((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, path: p, method, headers: { host } }, (res) => {
      res.resume();
      resolve(res.statusCode ?? 0);
    });
    req.on('error', reject);
    req.end();
  });

test('server serves the page, the compiled client and the state, with a strict CSP', async () => {
  const page = await get('/');
  assert.equal(page.status, 200);
  assert.match(page.headers.get('content-security-policy') ?? '', /default-src 'none'; script-src 'self'/);
  const html = await page.text();
  assert.match(html, /<script src="\/app.js"/);
  assert.match(html, /name="factory-token" content="test-token"/, 'the page carries the request token');
  const js = await get('/app.js');
  assert.equal(js.headers.get('content-type'), 'text/javascript; charset=utf-8');
  const code = await js.text();
  assert.ok(!/interface State|: string\b/.test(code), 'compiled to JavaScript');
  new Function(code.replace(/^\s*import .*$/gm, '')); // parses as JavaScript
  const state = (await (await get('/api/state')).json()) as { project: { name: string } };
  assert.equal(state.project.name, 'shop');
});

test('server only answers to localhost, and only the chat routes accept POST', async () => {
  assert.equal((await get('/api/state', { method: 'POST' })).status, 405);
  assert.equal((await get('/api/state', { method: 'PUT' })).status, 405);
  assert.equal(await status('/', 'evil.example'), 421);
  assert.equal(await status('/', `evil.example:${port}`), 421);
  assert.equal(await status('/', `localhost:${port}`), 200);
  assert.equal(await status('/.env', `127.0.0.1:${port}`), 404);
  assert.equal(await status('/../../factory.config.yaml', `127.0.0.1:${port}`), 404);
});

test('server says how to build the client when it is missing', async () => {
  const s = createServer((req, res) => handler(hub, 1, { clientFile: path.join(hub, 'no-such-build', 'app.js') })(req, res));
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', () => r()));
  const p = (s.address() as AddressInfo).port;
  s.removeAllListeners('request');
  s.on('request', (req, res) => handler(hub, p, { clientFile: path.join(hub, 'no-such-build', 'app.js') })(req, res));
  const res = await fetch(`http://127.0.0.1:${p}/app.js`);
  assert.equal(res.status, 503);
  assert.match(await res.text(), /make ui/);
  s.close();
});

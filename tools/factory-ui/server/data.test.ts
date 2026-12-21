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
import { collect, STAGES } from './data.ts';
import { handler } from './server.ts';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

const NOW = new Date('2026-03-10T12:00:00Z');
const hoursAgo = (h: number) => new Date(NOW.getTime() - h * 3_600_000).toISOString();
let hub = '';
let prevWs: string | undefined;

function lines(file: string, rows: unknown[]): void {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
}

before(() => {
  hub = mkdtempSync(path.join(tmpdir(), 'ui-hub-'));
  prevWs = process.env.FACTORY_WORKSPACE;
  process.env.FACTORY_WORKSPACE = path.join(hub, '..', `${path.basename(hub)}-ws`);
  writeFileSync(path.join(hub, 'factory.config.yaml'), 'budgets:\n  max_tokens_per_ticket: 1000\n  max_fix_rounds: 3\n');
  for (const [name, key] of [
    ['shop', 'SHOP'],
    ['ops', 'OPS'],
  ]) {
    mkdirSync(path.join(hub, 'projects', name), { recursive: true });
    writeFileSync(
      path.join(hub, 'projects', name, 'project.yaml'),
      `tracker: linear\nboard: { team: ${key} }\nkeys: [${key}]\nrepos:\n  - { name: api, owner: acme, repo: ${name}-api, url: https://github.com/acme/${name}-api.git, role: api }\n`,
    );
  }
  const f = path.join(hub, '.factory');
  lines(path.join(f, 'events.jsonl'), [
    { at: hoursAgo(5), project: 'shop', ticket: 'SHOP-1', step: 'triage', title: 'Notes <b>bold</b>', url: 'https://linear.app/a/SHOP-1' },
    { at: hoursAgo(1), project: 'shop', ticket: 'SHOP-1', step: 'code' },
    { at: hoursAgo(2), project: 'shop', ticket: 'SHOP-2', step: 'plan-review', url: 'javascript:alert(1)' },
    { at: hoursAgo(80), project: 'shop', ticket: 'SHOP-3', step: 'review' },
    { at: hoursAgo(3), project: 'shop', ticket: 'SHOP-4', step: 'pr', prs: { api: 'https://github.com/acme/shop-api/pull/9' } },
    { at: hoursAgo(1), project: 'shop', ticket: 'SHOP-4', step: 'in-review' },
    { at: hoursAgo(1), project: 'ops', ticket: 'OPS-1', step: 'code' },
  ]);
  lines(path.join(f, 'metrics.jsonl'), [
    { ticket: 'SHOP-1', at: hoursAgo(1), step: 'pick', tokens: 300, costUsd: 1.25, models: { 'claude-sonnet': { input: 200, output: 50, cacheWrite: 10, cacheRead: 900, costUsd: 1 }, 'claude-haiku': { input: 30, output: 10, cacheWrite: 0, cacheRead: 0, costUsd: 0.25 } } },
    { ticket: 'OPS-1', at: hoursAgo(1), step: 'pick', tokens: 999, costUsd: 9, models: { x: { input: 999, output: 0, cacheWrite: 0, cacheRead: 0, costUsd: 9 } } },
  ]);
  lines(path.join(f, 'agents.jsonl'), [
    { at: hoursAgo(2), event: 'SubagentStart', agent_type: 'coder', agent_id: 'a', project: 'shop', ticket: 'SHOP-1' },
    { at: hoursAgo(1.5), event: 'SubagentStop', agent_type: 'coder', agent_id: 'a', project: 'shop', ticket: 'SHOP-1' },
    { at: hoursAgo(1), event: 'SubagentStart', agent_type: 'coder', agent_id: 'b', project: 'ops', ticket: 'OPS-1' },
  ]);
  mkdirSync(path.join(f, 'budget'), { recursive: true });
  writeFileSync(path.join(f, 'budget', 'SHOP-3.json'), JSON.stringify({ ticket: 'SHOP-3', fixRounds: 3, tokens: 900, turns: 1, runs: [], blocked: true, blockedReason: 'fix rounds exhausted' }));
  mkdirSync(path.join(f, 'evidence', 'SHOP-4'), { recursive: true });
  writeFileSync(path.join(f, 'evidence', 'SHOP-4', 'security.md'), '**Security checks**: pass\n');
});

after(() => {
  if (prevWs === undefined) delete process.env.FACTORY_WORKSPACE;
  else process.env.FACTORY_WORKSPACE = prevWs;
});

test('collect places each ticket of the chosen project on the floor by its latest step', () => {
  const s = collect(hub, 'shop', NOW);
  assert.equal(s.project, 'shop');
  assert.deepEqual(s.projects.map((p) => p.name), ['ops', 'shop']);
  assert.deepEqual(s.projects[1].repos, [{ name: 'api', url: 'https://github.com/acme/shop-api', role: 'api' }]);
  const t = Object.fromEntries(s.tickets.map((x) => [x.id, x]));
  assert.deepEqual(Object.keys(t).sort(), ['SHOP-1', 'SHOP-2', 'SHOP-3', 'SHOP-4']);
  assert.deepEqual([t['SHOP-1'].stage, t['SHOP-1'].state, t['SHOP-1'].title], ['build', 'working', 'Notes <b>bold</b>']);
  assert.deepEqual([t['SHOP-2'].stage, t['SHOP-2'].state, t['SHOP-2'].url], ['approve', 'waiting', null]);
  assert.deepEqual([t['SHOP-3'].state, t['SHOP-3'].stale, t['SHOP-3'].budget.reason], ['blocked', true, 'fix rounds exhausted']);
  assert.deepEqual([t['SHOP-4'].stage, t['SHOP-4'].repos], ['merge', [{ name: 'api', branch: null, pr: 'https://github.com/acme/shop-api/pull/9' }]]);
  assert.equal(t['SHOP-4'].evidence.security, '**Security checks**: pass\n');
  const stage = Object.fromEntries(s.stages.map((x) => [x.id, x]));
  assert.deepEqual(s.stages.map((x) => x.id), STAGES.map((x) => x.id));
  assert.deepEqual([stage.build.count, stage.build.active, stage.quality.count, stage.quality.failed, stage.approve.count], [1, true, 0, true, 1]);
  assert.deepEqual(s.attention, { waiting: ['SHOP-4', 'SHOP-2'], failed: ['SHOP-3'], stale: [] });
});

test('collect sums usage for the chosen project only', () => {
  const u = collect(hub, 'shop', NOW).usage;
  assert.deepEqual(u.totals, { runs: 1, input: 230, output: 60, cacheRead: 900, cacheWrite: 10, costUsd: 1.25, firstPassRate: 0 });
  assert.deepEqual(u.byModel.map((m) => m.model), ['claude-sonnet', 'claude-haiku']);
  assert.deepEqual(u.byAgent, [{ agent: 'coder', runs: 1, minutes: 30 }]);
  assert.equal(u.byDay.length, 14);
  assert.equal(u.byDay[13].day, '2026-03-10');
  assert.deepEqual(u.byDay[13], { day: '2026-03-10', input: 230, output: 60, costUsd: 1.25 });
  assert.equal(u.byDay[0].input, 0);
  assert.equal(collect(hub, 'ops', NOW).usage.totals.costUsd, 9);
});

test('collect with no projects is empty, not an error', () => {
  const empty = mkdtempSync(path.join(tmpdir(), 'ui-empty-'));
  const s = collect(empty, null, NOW);
  assert.deepEqual([s.project, s.tickets.length, s.projects.length], [null, 0, 0]);
});

// ---- server -------------------------------------------------------------------------
let server: Server;
let port = 0;
before(async () => {
  // Build the client the way make ui-build does, into this test's own folder.
  const out = mkdtempSync(path.join(tmpdir(), 'factory-ui-build-'));
  const tsc = spawnSync(path.join(root, 'node_modules', '.bin', 'tsc'), ['-p', path.join(root, 'tools/factory-ui/tsconfig.json'), '--noEmit', 'false', '--outDir', out], { encoding: 'utf8' });
  assert.equal(tsc.status, 0, tsc.stdout + tsc.stderr);
  server = createServer((req, res) => handler(hub, port, path.join(out, 'app.js'))(req, res));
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
  assert.match(await page.text(), /<script src="\/app.js"/);
  const js = await get('/app.js');
  assert.equal(js.headers.get('content-type'), 'text/javascript; charset=utf-8');
  const code = await js.text();
  assert.ok(!/interface State|: string\b/.test(code), 'compiled to JavaScript');
  new Function(code.replace(/^\s*import .*$/gm, '')); // parses as JavaScript
  const state = (await (await get('/api/state?project=ops')).json()) as { project: string };
  assert.equal(state.project, 'ops');
});

test('server is read-only and only answers to localhost', async () => {
  assert.equal((await get('/api/state', { method: 'POST' })).status, 405);
  assert.equal(await status('/', 'evil.example'), 421);
  assert.equal(await status('/', `evil.example:${port}`), 421);
  assert.equal(await status('/', `localhost:${port}`), 200);
  assert.equal(await status('/.env', `127.0.0.1:${port}`), 404);
  assert.equal(await status('/../../factory.config.yaml', `127.0.0.1:${port}`), 404);
});

test('server says how to build the client when it is missing', async () => {
  const s = createServer((req, res) => handler(hub, 1, path.join(hub, 'no-such-build', 'app.js'))(req, res));
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', () => r()));
  const p = (s.address() as AddressInfo).port;
  s.removeAllListeners('request');
  s.on('request', (req, res) => handler(hub, p, path.join(hub, 'no-such-build', 'app.js'))(req, res));
  const res = await fetch(`http://127.0.0.1:${p}/app.js`);
  assert.equal(res.status, 503);
  assert.match(await res.text(), /make ui/);
  s.close();
});

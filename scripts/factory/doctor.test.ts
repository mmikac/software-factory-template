import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { connect } from './connect.ts';
import { doctor, laptopChecks } from './doctor.ts';
import type { TrackerAdapter } from './tracker/adapter.ts';
import type { Exec } from './workspace.ts';

let hub = '';
let prevWs: string | undefined;

before(() => {
  hub = mkdtempSync(path.join(tmpdir(), 'doctor-hub-'));
  prevWs = process.env.FACTORY_WORKSPACE;
  process.env.FACTORY_WORKSPACE = `${hub}.ws`;
  writeFileSync(path.join(hub, 'factory.config.yaml'), 'git:\n  branches: { chore: chore/ }\n');
  const dir = hub;
  mkdirSync(path.join(dir, 'profiles'), { recursive: true });
  writeFileSync(
    path.join(dir, 'project.yaml'),
    'name: shop\ntracker: jira\nboard: { site: acme.atlassian.net, project: SHOP }\nkeys: [SHOP]\nrepos:\n' +
      '  - { name: api, owner: acme, repo: shop-api, url: https://github.com/acme/shop-api.git, role: api }\n' +
      '  - { name: web, owner: acme, repo: shop-web, url: https://github.com/acme/shop-web.git, role: web }\n',
  );
  writeFileSync(path.join(dir, '.mcp.json'), JSON.stringify({ mcpServers: { other: { type: 'http', url: 'https://x.dev/mcp' } } }));
  writeFileSync(path.join(dir, 'profiles', 'api.yaml'), 'repo: api\napproved: true\ncheck: ["pnpm test"]\n');
  mkdirSync(path.join(`${hub}.ws`, 'api', '.git'), { recursive: true });
});

after(() => {
  if (prevWs === undefined) delete process.env.FACTORY_WORKSPACE;
  else process.env.FACTORY_WORKSPACE = prevWs;
});

const tools = (missing: string[] = [], unreachable: string[] = []): Exec => (cmd, args) => {
  if (missing.includes(cmd)) return { status: null, out: '' };
  if (cmd === 'gh' && args[0] === 'api') {
    if (args[1] === 'user') return { status: 0, out: 'dev' };
    return unreachable.some((u) => args[1].endsWith(u)) ? { status: 1, out: 'Not Found' } : { status: 0, out: 'main' };
  }
  return { status: 0, out: `${cmd} 1.0` };
};

test('laptopChecks: Node version, tools, gh login, graphify is only a warning', () => {
  const ok = laptopChecks(hub, tools(), '24.9.0');
  assert.ok(ok.every((c) => c.level === 'ok'), JSON.stringify(ok));
  const bad = laptopChecks(hub, tools(['graphify', 'claude']), '22.11.0');
  assert.deepEqual(bad.filter((c) => c.level !== 'ok').map((c) => [c.level, c.what]), [
    ['fail', 'Node 22.11.0'],
    ['fail', 'claude not found'],
    ['warn', 'graphify not found'],
  ]);
});

const board = (missingStatuses: string[] = []) => () => ({ check: async () => ({ user: 'Ann', missingStatuses }) }) as unknown as TrackerAdapter;

test('doctor reports each repo: reachable, cloned, profile, and the graph, with fixes', async () => {
  const { checks, ok } = await doctor(hub, tools([], ['shop-web']), board());
  const issues = checks.filter((c) => c.level !== 'ok').map((c) => `${c.level} ${c.what} -> ${c.fix}`);
  assert.equal(ok, false);
  assert.deepEqual(issues.map((i) => i.split(' -> ')[0]), [
    'warn no graph MCP server',
    'fail web: acme/shop-web not reachable with your gh login',
    'fail web: not cloned in ' + `${hub}.ws`,
    'warn web: no profile for web',
    'warn code graph not built (' + path.join(`${hub}.ws`, '.graph', 'graph.json') + ')',
  ]);
  assert.ok(checks.some((c) => c.level === 'ok' && c.what === 'api: profile approved (check: pnpm test)'));
  assert.ok(checks.some((c) => c.level === 'ok' && c.what === 'tracker: signed in as Ann'));
});

test('doctor with scan and graph off asks for neither', async () => {
  const file = path.join(hub, 'factory.config.yaml');
  const config = readFileSync(file, 'utf8');
  writeFileSync(file, `${config}scan: { enabled: false }\ngraph: { enabled: false }\n`);
  const { checks } = await doctor(hub, tools(['graphify']), board());
  writeFileSync(file, config);
  assert.doesNotMatch(checks.map((c) => c.fix ?? '').join(), /make (scan|graph)|pipx/);
  assert.ok(checks.some((c) => c.level === 'warn' && c.what === 'web: no profile for web: only its CI checks a change'));
  assert.ok(checks.some((c) => c.what === 'api: profile approved (check: pnpm test)'));
});

test('doctor fails on a missing key and on missing board statuses', async () => {
  const fails = async (tracker: () => TrackerAdapter) => (await doctor(hub, tools(), tracker)).checks.filter((c) => c.level === 'fail').map((c) => c.what).join();
  assert.match(await fails(board(['Plan review'])), /no status Plan review/);
  assert.match(await fails(() => { throw new Error('JIRA_API_TOKEN not set'); }), /tracker: JIRA_API_TOKEN not set/);
});

test('connect adds an https MCP server, and refuses keys, reserved names and http', () => {
  assert.equal(connect(hub, 'sentry', 'https://mcp.sentry.dev/mcp'), 'added');
  assert.equal(connect(hub, 'sentry', 'https://mcp.sentry.dev/mcp/v2'), 'updated');
  const mcp = JSON.parse(readFileSync(path.join(hub, '.mcp.json'), 'utf8')) as { mcpServers: Record<string, { url: string }> };
  assert.equal(mcp.mcpServers.sentry.url, 'https://mcp.sentry.dev/mcp/v2');
  assert.ok(mcp.mcpServers.other);
  assert.throws(() => connect(hub, 'graph', 'https://x.dev'), /managed by the factory/);
  assert.throws(() => connect(hub, 'x1', 'http://x.dev'), /https/);
  assert.throws(() => connect(hub, 'x1', 'https://x.dev/mcp?api_key=abc'), /looks like a key/);
  assert.throws(() => connect(hub, 'x1', 'https://user:pw@x.dev/mcp'), /looks like a key/);
  assert.throws(() => connect(hub, 'Bad Name', 'https://x.dev'), /lowercase/);
});

test('doctor without a project says to run make init', async () => {
  const empty = mkdtempSync(path.join(tmpdir(), 'doctor-empty-'));
  const { checks, ok } = await doctor(empty, tools());
  assert.equal(ok, false);
  assert.ok(checks.some((c) => c.level === 'fail' && /make init/.test(c.what)));
  assert.throws(() => connect(empty, 'x1', 'https://x.dev'), /make init/);
});

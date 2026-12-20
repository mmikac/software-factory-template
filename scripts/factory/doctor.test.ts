import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { connect } from './connect.ts';
import { doctor, laptopChecks } from './doctor.ts';
import type { Exec } from './workspace.ts';

let hub = '';
let prevWs: string | undefined;

before(() => {
  hub = mkdtempSync(path.join(tmpdir(), 'doctor-hub-'));
  prevWs = process.env.FACTORY_WORKSPACE;
  process.env.FACTORY_WORKSPACE = `${hub}.ws`;
  writeFileSync(path.join(hub, 'factory.config.yaml'), 'git:\n  branch_prefix: claude/\n');
  const dir = path.join(hub, 'projects', 'shop');
  mkdirSync(path.join(dir, 'profiles'), { recursive: true });
  writeFileSync(
    path.join(dir, 'project.yaml'),
    'tracker: jira\nboard: { site: acme.atlassian.net, project: SHOP }\nkeys: [SHOP]\nrepos:\n' +
      '  - { name: api, owner: acme, repo: shop-api, url: https://github.com/acme/shop-api.git, role: api }\n' +
      '  - { name: web, owner: acme, repo: shop-web, url: https://github.com/acme/shop-web.git, role: web }\n',
  );
  writeFileSync(path.join(dir, '.mcp.json'), JSON.stringify({ mcpServers: { atlassian: { type: 'http', url: 'https://mcp.atlassian.com/v2/mcp' } } }));
  writeFileSync(path.join(dir, 'profiles', 'api.yaml'), 'repo: api\napproved: true\ncheck: ["pnpm test"]\n');
  mkdirSync(path.join(`${hub}.ws`, 'shop', 'api', '.git'), { recursive: true });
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

test('doctor reports each repo: reachable, cloned, profile, and the graph, with fixes', () => {
  const { checks, ok } = doctor(hub, 'shop', tools([], ['shop-web']));
  const issues = checks.filter((c) => c.level !== 'ok').map((c) => `${c.level} ${c.what} -> ${c.fix}`);
  assert.equal(ok, false);
  assert.deepEqual(issues.map((i) => i.split(' -> ')[0]), [
    'warn shop: no graph MCP server',
    'fail shop/web: acme/shop-web not reachable with your gh login',
    'fail shop/web: not cloned in ' + path.join(`${hub}.ws`, 'shop'),
    'warn shop/web: no profile for web (make scan P=shop)',
    'warn shop: code graph not built (' + path.join(`${hub}.ws`, 'shop', '.graph', 'graph.json') + ')',
  ]);
  assert.ok(checks.some((c) => c.level === 'ok' && c.what === 'shop/api: profile approved (check: pnpm test)'));
  assert.ok(checks.some((c) => c.level === 'ok' && /atlassian MCP server configured/.test(c.what)));
});

test('connect adds an https MCP server to one project, and refuses keys, reserved names and http', () => {
  assert.equal(connect(hub, 'shop', 'sentry', 'https://mcp.sentry.dev/mcp'), 'added');
  assert.equal(connect(hub, 'shop', 'sentry', 'https://mcp.sentry.dev/mcp/v2'), 'updated');
  const mcp = JSON.parse(readFileSync(path.join(hub, 'projects', 'shop', '.mcp.json'), 'utf8')) as { mcpServers: Record<string, { url: string }> };
  assert.equal(mcp.mcpServers.sentry.url, 'https://mcp.sentry.dev/mcp/v2');
  assert.ok(mcp.mcpServers.atlassian);
  assert.throws(() => connect(hub, 'shop', 'graph', 'https://x.dev'), /managed by the factory/);
  assert.throws(() => connect(hub, 'shop', 'x1', 'http://x.dev'), /https/);
  assert.throws(() => connect(hub, 'shop', 'x1', 'https://x.dev/mcp?api_key=abc'), /looks like a key/);
  assert.throws(() => connect(hub, 'shop', 'x1', 'https://user:pw@x.dev/mcp'), /looks like a key/);
  assert.throws(() => connect(hub, 'shop', 'Bad Name', 'https://x.dev'), /lowercase/);
  assert.throws(() => connect(hub, 'nope', 'x1', 'https://x.dev'), /no project nope/);
});

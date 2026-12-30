import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { agentMcpFile, buildGraph, buildTicketGraph, ensureGraphServer, graphBuiltAt, graphFile, graphFor, readGraph, type Exec, type Graph } from './graph.ts';

let hub: string;

const write = (file: string, text: string): void => {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
};
const clone = (repo: string): string => path.join(`${hub}.ws`, repo);

function project(repos: string[], cloned = repos): void {
  const list = repos.map((r) => `  - name: ${r}\n    owner: acme\n    repo: ${r}\n    url: https://github.com/acme/${r}\n    role: api`).join('\n');
  writeFileSync(path.join(hub, 'project.yaml'), `name: shop\ntracker: linear\nboard:\n  team: SHOP\nkeys: [SHOP]\nrepos:\n${list}\ncompliance: []\n`);
  writeFileSync(path.join(hub, '.mcp.json'), JSON.stringify({ mcpServers: { sentry: { type: 'http', url: 'x' } } }));
  for (const r of cloned) {
    mkdirSync(clone(r), { recursive: true });
    spawnSync('git', ['init', '-q'], { cwd: clone(r) });
  }
}

/** A fake graphify and git. `update` indexes a dir as one node per source file; `heads` are the repos' commits. */
function fake(calls: string[][], opts: { fail?: string[]; heads?: Record<string, string>; offline?: boolean } = {}): Exec {
  return (cmd, args, cwd) => {
    if (cmd === 'git') {
      if (args[0] === 'fetch') return { status: opts.offline ? 1 : 0, out: '' };
      return { status: 0, out: args[0] === 'rev-parse' ? (opts.heads?.[path.basename(cwd)] ?? 'c1') : '' };
    }
    calls.push([cmd, ...args]);
    if (args[0] === 'update') {
      if (opts.fail?.some((f) => args[1].endsWith(f))) return { status: 1, out: 'parse error' };
      const files = spawnSync('git', ['ls-files', '--others', '--exclude-standard'], { cwd: args[1], encoding: 'utf8' }).stdout.split('\n').filter((f) => f.startsWith('src/'));
      const repo = path.basename(args[1]);
      write(path.join(args[1], 'graphify-out', 'graph.json'), JSON.stringify({ nodes: files.map((f) => ({ id: `${repo}::${f}`, label: 'handler()', source_file: f, source_location: 'L2' })), links: [] }));
    }
    if (args[0] === 'merge-graphs') {
      const merged: Graph = { nodes: [], links: [] };
      for (const f of args.slice(1, args.indexOf('--out'))) {
        const repo = path.basename(path.dirname(path.dirname(f)));
        merged.nodes.push(...readGraph(f).nodes.map((n) => ({ ...n, repo })));
      }
      writeFileSync(args[args.indexOf('--out') + 1], JSON.stringify(merged));
    }
    return { status: 0, out: '' };
  };
}
const indexed = (calls: string[][]): string[] => calls.filter((c) => c[1] === 'update').map((c) => path.relative(`${hub}.ws`, c[2]));

beforeEach(() => {
  hub = mkdtempSync(path.join(tmpdir(), 'graph-hub-'));
  process.env.FACTORY_WORKSPACE = `${hub}.ws`;
});
afterEach(() => {
  delete process.env.FACTORY_WORKSPACE;
});

describe('graph', () => {
  it('indexes every clone, names files by repo, links calls between repos and adds the MCP server', () => {
    project(['api', 'web']);
    write(path.join(clone('api'), 'src/orders.ts'), "@Controller('orders')\n@Get(':id')\nfind() {}\n");
    write(path.join(clone('web'), 'src/page.ts'), "// page\nfetch(`/api/orders/${id}`);\n");
    const calls: string[][] = [];
    const r = buildGraph(hub, { exec: fake(calls) });
    assert.deepEqual([r.repos, r.updated, r.skipped], [['api', 'web'], ['api', 'web'], []]);
    assert.match(r.summary, /2 repos, 2 nodes, 1 links, 1 of them calls between repos/);
    const g = readGraph(graphFile(hub));
    assert.deepEqual(g.nodes.map((n) => [n.repo, n.source_file]), [['api', 'api/src/orders.ts'], ['web', 'web/src/page.ts']]);
    assert.deepEqual([g.links[0].source, g.links[0].target, g.links[0].context, g.links[0].confidence], ['web::src/page.ts', 'api::src/orders.ts', 'http GET /orders/:', 'INFERRED']);
    const mcp = JSON.parse(readFileSync(path.join(hub, '.mcp.json'), 'utf8')) as { mcpServers: Record<string, unknown> };
    assert.deepEqual(mcp.mcpServers.graph, { type: 'stdio', command: 'graphify-mcp', args: ['${FACTORY_GRAPH}'] });
    assert.ok(mcp.mcpServers.sentry);
    assert.equal(ensureGraphServer(hub), false);
  });

  it('indexes only the repos whose commit changed, unless asked for all', () => {
    project(['api', 'web']);
    buildGraph(hub, { exec: fake([]) });
    assert.ok(graphBuiltAt(hub));
    let calls: string[][] = [];
    assert.equal(buildGraph(hub, { exec: fake(calls) }).summary, 'already up to date');
    assert.deepEqual(indexed(calls), []);
    calls = [];
    assert.deepEqual(buildGraph(hub, { exec: fake(calls, { heads: { web: 'c2' } }) }).updated, ['web']);
    assert.deepEqual(indexed(calls), ['web']);
    calls = [];
    buildGraph(hub, { all: true, exec: fake(calls, { heads: { web: 'c2' } }) });
    assert.deepEqual(indexed(calls), ['api', 'web']);
    const exclude = readFileSync(path.join(clone('api'), '.git', 'info', 'exclude'), 'utf8');
    assert.equal(exclude.match(/graphify-out/g)?.length, 1);
  });

  it('works offline, and skips repos that are missing or fail', () => {
    project(['api', 'web', 'mobile'], ['api', 'web']);
    write(path.join(clone('api'), 'src/a.ts'), 'x');
    const r = buildGraph(hub, { exec: fake([], { fail: ['web'], offline: true }) });
    assert.deepEqual(r.repos, ['api']);
    assert.match(r.skipped.join(), /mobile \(no clone/);
    assert.match(r.skipped.join(), /web \(graphify update failed/);
    assert.match(r.skipped.join(), /api: fetch failed, using the clone as it is/);
    assert.equal(readGraph(graphFile(hub)).nodes[0].source_file, 'api/src/a.ts');
  });

  it("a ticket's graph has its worktree's code and the clones of the other repos", () => {
    project(['api', 'web']);
    write(path.join(clone('api'), 'src/old.ts'), 'x');
    write(path.join(clone('web'), 'src/page.ts'), 'x');
    buildGraph(hub, { exec: fake([]) });
    assert.equal(graphFor(hub, 'SHOP-1'), graphFile(hub));
    const tree = path.join(`${hub}.ws`, '.worktrees', 'SHOP-1', 'api');
    write(path.join(tree, 'src/new.ts'), 'x');
    spawnSync('git', ['init', '-q'], { cwd: tree });
    const calls: string[][] = [];
    const file = buildTicketGraph(hub, 'SHOP-1', fake(calls));
    assert.deepEqual(indexed(calls), ['.worktrees/SHOP-1/api']);
    assert.deepEqual(readGraph(file).nodes.map((n) => n.source_file), ['api/src/new.ts', 'web/src/page.ts']);
    assert.equal(graphFor(hub, 'shop-1'), file);
  });

  it('fails clearly when graphify is not installed or nothing could be indexed', () => {
    project(['api']);
    assert.throws(() => buildGraph(hub, { exec: () => ({ status: null, out: '' }) }), /graphify is not installed/);
    assert.throws(() => buildGraph(hub, { exec: fake([], { fail: ['api'] }) }), /no repo could be indexed/);
    assert.equal(graphBuiltAt(hub), undefined);
  });
});

describe('the graph turned off', () => {
  it('builds nothing, is used by nobody, and agents do not get its server', () => {
    project(['api']);
    buildGraph(hub, { exec: fake([]) });
    assert.ok(graphFor(hub, 'SHOP-1'));
    assert.equal(agentMcpFile(hub), path.join(hub, '.mcp.json'));

    writeFileSync(path.join(hub, 'factory.config.yaml'), 'graph: { enabled: false }\n');
    assert.throws(() => buildGraph(hub, { exec: fake([]) }), /turned off.*graph: \{ enabled: true \}/);
    assert.equal(graphFor(hub, 'SHOP-1'), undefined, 'an older graph is not used');
    const servers = JSON.parse(readFileSync(agentMcpFile(hub) ?? '', 'utf8')) as { mcpServers: object };
    assert.deepEqual(Object.keys(servers.mcpServers), ['sentry'], 'the other servers stay');

    writeFileSync(path.join(hub, 'project.yaml'), `${readFileSync(path.join(hub, 'project.yaml'), 'utf8')}settings: { graph: { enabled: true } }\n`);
    assert.ok(graphFor(hub, 'SHOP-1'), 'a factory can turn it on again');
  });
});

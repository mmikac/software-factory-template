import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { buildGraph, ensureGraphServer, graphAgeHours, graphFile, type Exec } from './graph.ts';

let hub: string;

function project(repos: string[], cloned = repos): void {
  const dir = path.join(hub, 'projects', 'shop');
  mkdirSync(dir, { recursive: true });
  const list = repos.map((r) => `  - name: ${r}\n    owner: acme\n    repo: ${r}\n    url: https://github.com/acme/${r}\n    role: api`).join('\n');
  writeFileSync(
    path.join(dir, 'project.yaml'),
    `name: shop\ntracker: linear\nboard:\n  team: SHOP\nkeys: [SHOP]\nrepos:\n${list}\ncompliance: []\n`,
  );
  writeFileSync(path.join(dir, '.mcp.json'), JSON.stringify({ mcpServers: { linear: { type: 'http', url: 'x' } } }));
  for (const r of cloned) mkdirSync(path.join(`${hub}.ws`, 'shop', r, '.git', 'info'), { recursive: true });
}

/** A fake graphify: `update` writes graphify-out/graph.json, `merge-graphs` writes --out. */
function fakeGraphify(calls: string[][], fail: string[] = []): Exec {
  return (cmd, args) => {
    calls.push([cmd, ...args]);
    if (args[0] === 'update') {
      if (fail.some((f) => args[1].endsWith(f))) return { status: 1, out: 'parse error' };
      mkdirSync(path.join(args[1], 'graphify-out'), { recursive: true });
      writeFileSync(path.join(args[1], 'graphify-out', 'graph.json'), JSON.stringify({ repo: path.basename(args[1]) }));
    }
    if (args[0] === 'merge-graphs') {
      writeFileSync(args[args.indexOf('--out') + 1], '{"merged":true}');
      return { status: 0, out: 'Merged 2 graphs: 10 nodes, 12 edges' };
    }
    return { status: 0, out: '' };
  };
}

beforeEach(() => {
  hub = mkdtempSync(path.join(tmpdir(), 'graph-hub-'));
  process.env.FACTORY_WORKSPACE = `${hub}.ws`;
});
afterEach(() => {
  delete process.env.FACTORY_WORKSPACE;
});

describe('graph', () => {
  it('indexes every clone, merges them and adds the graph MCP server', () => {
    project(['api', 'web']);
    const calls: string[][] = [];
    const r = buildGraph(hub, 'shop', fakeGraphify(calls));
    assert.deepEqual(r.repos, ['api', 'web']);
    assert.equal(r.summary, 'Merged 2 graphs: 10 nodes, 12 edges');
    assert.deepEqual(calls.filter((c) => c[1] === 'update').map((c) => path.basename(c[2])), ['api', 'web']);
    assert.ok(calls.every((c) => c[1] !== 'update' || c.includes('--no-cluster')));
    assert.equal(readFileSync(graphFile(hub, 'shop'), 'utf8'), '{"merged":true}');
    const built = JSON.parse(readFileSync(path.join(path.dirname(graphFile(hub, 'shop')), 'built.json'), 'utf8'));
    assert.deepEqual(built.repos, ['api', 'web']);
    const exclude = readFileSync(path.join(`${hub}.ws`, 'shop', 'api', '.git', 'info', 'exclude'), 'utf8');
    assert.equal(exclude, 'graphify-out/\n');
    const mcp = JSON.parse(readFileSync(path.join(hub, 'projects', 'shop', '.mcp.json'), 'utf8'));
    assert.deepEqual(mcp.mcpServers.graph, { type: 'stdio', command: 'graphify-mcp', args: ['${FACTORY_GRAPH}'] });
    assert.ok(mcp.mcpServers.linear);
  });

  it('copies a single repo graph and skips repos that are missing or fail', () => {
    project(['api', 'web', 'mobile'], ['api', 'web']);
    const calls: string[][] = [];
    const r = buildGraph(hub, 'shop', fakeGraphify(calls, ['web']));
    assert.deepEqual(r.repos, ['api']);
    assert.equal(r.summary, '1 repo, copied');
    assert.equal(r.skipped.length, 2);
    assert.match(r.skipped.join(), /mobile \(no clone\)/);
    assert.match(r.skipped.join(), /web \(graphify update failed/);
    assert.ok(!calls.some((c) => c[1] === 'merge-graphs'));
    assert.equal(readFileSync(graphFile(hub, 'shop'), 'utf8'), '{"repo":"api"}');
  });

  it('does not add graphify-out to the exclude file twice', () => {
    project(['api']);
    buildGraph(hub, 'shop', fakeGraphify([]));
    buildGraph(hub, 'shop', fakeGraphify([]));
    const exclude = readFileSync(path.join(`${hub}.ws`, 'shop', 'api', '.git', 'info', 'exclude'), 'utf8');
    assert.equal(exclude, 'graphify-out/\n');
  });

  it('fails clearly when graphify is not installed or nothing could be indexed', () => {
    project(['api']);
    assert.throws(() => buildGraph(hub, 'shop', () => ({ status: null, out: '' })), /graphify is not installed/);
    assert.throws(() => buildGraph(hub, 'shop', fakeGraphify([], ['api'])), /no repo could be indexed/);
  });

  it('reports the graph age and leaves an existing graph server alone', () => {
    project(['api']);
    assert.equal(graphAgeHours(hub, 'shop'), Infinity);
    buildGraph(hub, 'shop', fakeGraphify([]));
    const t = Date.now() / 1000 - 30 * 3600;
    utimesSync(graphFile(hub, 'shop'), t, t);
    assert.ok(Math.abs(graphAgeHours(hub, 'shop') - 30) < 0.1);
    assert.equal(ensureGraphServer(hub, 'shop'), false);
  });
});

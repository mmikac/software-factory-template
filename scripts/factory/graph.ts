#!/usr/bin/env node
// The project's code graph (spec section 15): one graph over all of a project's repos.
//
//   node scripts/factory/graph.ts build <project>          (make graph [P=<project>])
//   node scripts/factory/graph.ts ensure <project> [hours]  rebuild if missing or older than [24] hours
//
// Uses graphify (pipx install "graphifyy[mcp]"): `graphify update <clone> --no-cluster`
// indexes each clone with tree-sitter (offline, no LLM), then `graphify merge-graphs`
// joins them into <workspace>/<project>/.graph/graph.json with every node tagged by
// its repo. Agents query it through the project's `graph` MCP server (graphify-mcp).
// graphify writes graphify-out/ inside each clone; it is kept out of git through
// the clone's .git/info/exclude, so nothing shows up in the repos.

import { spawnSync } from 'node:child_process';
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { projectDir, projectWorkspace } from './paths.ts';
import { readProject } from './projects.ts';

export type Exec = (cmd: string, args: string[], cwd: string) => { status: number | null; out: string };

const realExec: Exec = (cmd, args, cwd) => {
  const r = spawnSync(cmd, args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  return { status: r.error ? null : r.status, out: `${r.stdout ?? ''}${r.stderr ?? ''}`.trim() };
};

export const GRAPH_SERVER = { type: 'stdio', command: 'graphify-mcp', args: ['${FACTORY_GRAPH}'] };

export function graphFile(hub: string, project: string): string {
  return path.join(projectWorkspace(hub, project), '.graph', 'graph.json');
}

/** Adds the `graph` MCP server to the project's .mcp.json if it isn't there. Returns true if it changed. */
export function ensureGraphServer(hub: string, project: string): boolean {
  const file = path.join(projectDir(hub, project), '.mcp.json');
  const mcp = existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as { mcpServers?: Record<string, unknown> }) : {};
  mcp.mcpServers ??= {};
  if (mcp.mcpServers.graph) return false;
  mcp.mcpServers.graph = GRAPH_SERVER;
  writeFileSync(file, JSON.stringify(mcp, null, 2) + '\n');
  return true;
}

function excludeGraphOut(clone: string): void {
  const exclude = path.join(clone, '.git', 'info', 'exclude');
  mkdirSync(path.dirname(exclude), { recursive: true });
  const text = existsSync(exclude) ? readFileSync(exclude, 'utf8') : '';
  if (!text.split('\n').includes('graphify-out/')) appendFileSync(exclude, `${text && !text.endsWith('\n') ? '\n' : ''}graphify-out/\n`);
}

export interface GraphResult {
  file: string;
  repos: string[];
  skipped: string[];
  summary: string;
}

export function buildGraph(hub: string, projectName: string, exec: Exec = realExec): GraphResult {
  if (exec('graphify', ['--help'], hub).status !== 0) {
    throw new Error('graphify is not installed. Install it: pipx install "graphifyy[mcp]" (SETUP.md)');
  }
  const p = readProject(hub, projectName);
  const ws = projectWorkspace(hub, projectName);
  const graphs: string[] = [];
  const repos: string[] = [];
  const skipped: string[] = [];
  for (const r of p.repos) {
    const clone = path.join(ws, r.name);
    if (!existsSync(path.join(clone, '.git'))) {
      skipped.push(`${r.name} (no clone)`);
      continue;
    }
    excludeGraphOut(clone);
    const u = exec('graphify', ['update', clone, '--no-cluster'], ws);
    const g = path.join(clone, 'graphify-out', 'graph.json');
    if (u.status !== 0 || !existsSync(g)) {
      skipped.push(`${r.name} (graphify update failed: ${u.out.split('\n').slice(-3).join(' ')})`);
      continue;
    }
    graphs.push(g);
    repos.push(r.name);
  }
  if (!graphs.length) throw new Error(`no repo could be indexed: ${skipped.join('; ')}`);
  const out = graphFile(hub, projectName);
  mkdirSync(path.dirname(out), { recursive: true });
  let summary: string;
  if (graphs.length === 1) {
    copyFileSync(graphs[0], out);
    summary = `1 repo, copied`;
  } else {
    const m = exec('graphify', ['merge-graphs', ...graphs, '--out', out], ws);
    if (m.status !== 0) throw new Error(`graphify merge-graphs failed: ${m.out}`);
    summary = m.out.split('\n').find((l) => l.startsWith('Merged')) ?? 'merged';
  }
  writeFileSync(path.join(path.dirname(out), 'built.json'), JSON.stringify({ at: new Date().toISOString(), repos, skipped }, null, 2) + '\n');
  ensureGraphServer(hub, projectName);
  return { file: out, repos, skipped, summary };
}

/** Hours since the graph was built, or Infinity if it doesn't exist. */
export function graphAgeHours(hub: string, project: string, now = Date.now()): number {
  const f = graphFile(hub, project);
  return existsSync(f) ? (now - statSync(f).mtimeMs) / 3_600_000 : Infinity;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const hub = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
  const [cmd, project, hours] = process.argv.slice(2);
  try {
    if ((cmd === 'build' || cmd === 'ensure') && project) {
      const max = Number(hours ?? 24);
      if (cmd === 'ensure' && graphAgeHours(hub, project) < max) {
        console.log(`graph of ${project} is fresh (${graphAgeHours(hub, project).toFixed(1)} h old)`);
      } else {
        const r = buildGraph(hub, project);
        console.log(`graph of ${project}: ${r.summary} -> ${r.file}`);
        for (const s of r.skipped) console.log(`  skipped ${s}`);
      }
    } else {
      process.stderr.write('usage: graph.ts build|ensure <project> [hours]\n');
      process.exit(2);
    }
  } catch (e) {
    process.stderr.write(`graph: ${(e as Error).message}\n`);
    process.exit(1);
  }
}

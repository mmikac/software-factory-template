#!/usr/bin/env node
// The project's code graph (spec section 15): one graph over all the project's repos.
//
//   node scripts/factory/graph.ts build [--all]   (make graph) fetch the repos and index those
//                                                 with new commits, or all of them
//   node scripts/factory/graph.ts mcp-file        the MCP servers for `make claude`
//
// graphify (pipx install "graphifyy[mcp]") indexes each repo with tree-sitter (offline, no
// LLM) and merges them. contracts.ts then adds the calls that cross repos over HTTP and
// GraphQL. Two graphs come out of it, in workspace/.graph/:
//   graph.json   the default branches; a repo is indexed again when its commit changed
//   <ID>.json    a ticket's own code: its worktrees over the clones, so review sees the change
// Agents query them through the `graph` MCP server; the factory's code reads them directly to
// build each agent's context (context.ts). Paths are `<repo>/<path>`.

import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { howToTurnOn, isOn } from './config.ts';
import { contractLinks, scanContracts } from './contracts.ts';
import { commandEnv } from './git-env.ts';
import { mcpFile, workspaceRoot, worktreesRoot } from './paths.ts';
import { silent, watchExec, withProgress, type Progress } from './progress.ts';
import { readProject } from './project.ts';
import { updateClone } from './workspace.ts';

export type Exec = (cmd: string, args: string[], cwd: string) => { status: number | null; out: string };

const realExec: Exec = (cmd, args, cwd) => {
  const r = spawnSync(cmd, args, { cwd, env: commandEnv(cmd), encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024 });
  return { status: r.error ? null : r.status, out: `${r.stdout ?? ''}${r.stderr ?? ''}`.trim() };
};

/** The parts of graphify's graph.json that the factory reads. */
export interface GraphNode {
  id: string;
  label: string;
  repo?: string;
  source_file?: string;
  /** `L<line>`. */
  source_location?: string;
}
export interface GraphLink {
  source: string;
  target: string;
  relation: string;
  context?: string;
  confidence?: string;
  source_file?: string;
  source_location?: string;
}
export interface Graph {
  nodes: GraphNode[];
  links: GraphLink[];
}

export const GRAPH_SERVER = { type: 'stdio', command: 'graphify-mcp', args: ['${FACTORY_GRAPH}'] };

const graphDir = (factory: string): string => path.join(workspaceRoot(factory), '.graph');

export function graphFile(factory: string): string {
  return path.join(graphDir(factory), 'graph.json');
}

export function ticketGraphFile(factory: string, ticket: string): string {
  return path.join(graphDir(factory), `${ticket.toUpperCase()}.json`);
}

/** The best graph there is for a ticket: its own, else the project's, else none (also when the graph is off). */
export function graphFor(factory: string, ticket: string): string | undefined {
  return isOn(factory, 'graph') ? [ticketGraphFile(factory, ticket), graphFile(factory)].find((f) => existsSync(f)) : undefined;
}

/** The MCP servers an agent gets: .mcp.json, without the graph server when the graph is off. */
export function agentMcpFile(factory: string): string | undefined {
  const file = mcpFile(factory);
  if (!existsSync(file) || isOn(factory, 'graph')) return existsSync(file) ? file : undefined;
  const mcp = JSON.parse(readFileSync(file, 'utf8')) as { mcpServers?: Record<string, unknown> };
  const { graph: _off, ...mcpServers } = mcp.mcpServers ?? {};
  const out = path.join(factory, '.factory', 'mcp.json');
  mkdirSync(path.dirname(out), { recursive: true });
  const tmp = `${out}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify({ ...mcp, mcpServers }, null, 2) + '\n');
  renameSync(tmp, out); // another run may be reading it
  return out;
}

export function readGraph(file: string): Graph {
  const g = JSON.parse(readFileSync(file, 'utf8')) as Partial<Graph>;
  return { nodes: g.nodes ?? [], links: g.links ?? [] };
}

/** Adds the `graph` MCP server to .mcp.json if it isn't there. Returns true if it changed. */
export function ensureGraphServer(factory: string): boolean {
  const file = mcpFile(factory);
  const mcp = existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as { mcpServers?: Record<string, unknown> }) : {};
  mcp.mcpServers ??= {};
  if (mcp.mcpServers.graph) return false;
  mcp.mcpServers.graph = GRAPH_SERVER;
  writeFileSync(file, JSON.stringify(mcp, null, 2) + '\n');
  return true;
}

/** Keeps graphify's output out of git in this repo; its worktrees share the same exclude file. */
function excludeGraphOut(clone: string): void {
  const exclude = path.join(clone, '.git', 'info', 'exclude');
  mkdirSync(path.dirname(exclude), { recursive: true });
  const text = existsSync(exclude) ? readFileSync(exclude, 'utf8') : '';
  if (!text.split('\n').includes('graphify-out/')) appendFileSync(exclude, `${text && !text.endsWith('\n') ? '\n' : ''}graphify-out/\n`);
}

const indexOf = (dir: string): string => path.join(dir, 'graphify-out', 'graph.json');

/** Indexes one checkout. Returns the problem, or undefined. */
function index(dir: string, exec: Exec): string | undefined {
  const u = exec('graphify', ['update', dir, '--no-cluster'], path.dirname(dir));
  return u.status === 0 && existsSync(indexOf(dir)) ? undefined : `graphify update failed: ${u.out.split('\n').slice(-3).join(' ')}`;
}

/** Joins the indexes of `repos`, names every file `<repo>/<path>`, adds the cross-repo calls. */
function assemble(repos: { name: string; dir: string }[], out: string, exec: Exec): { nodes: number; links: number; contracts: number } {
  mkdirSync(path.dirname(out), { recursive: true });
  const tmp = `${out}.${process.pid}.tmp`;
  if (repos.length > 1) {
    const m = exec('graphify', ['merge-graphs', ...repos.map((r) => indexOf(r.dir)), '--out', tmp], path.dirname(out));
    if (m.status !== 0) throw new Error(`graphify merge-graphs failed: ${m.out}`);
  } else {
    writeFileSync(tmp, readFileSync(indexOf(repos[0].dir)));
  }
  const raw = JSON.parse(readFileSync(tmp, 'utf8')) as Graph & Record<string, unknown>;
  const names = new Set(repos.map((r) => r.name));
  const named = (repo: string | undefined, file: string | undefined): string | undefined => (file && repo && !file.startsWith(`${repo}/`) ? `${repo}/${file}` : file);
  const repoOf = new Map<string, string | undefined>();
  for (const n of raw.nodes) {
    n.repo = repos.length === 1 ? repos[0].name : names.has(n.repo ?? '') ? n.repo : undefined;
    n.source_file = named(n.repo, n.source_file);
    repoOf.set(n.id, n.repo);
  }
  for (const l of raw.links) l.source_file = named(repoOf.get(l.source) ?? repoOf.get(l.target), l.source_file);
  const { servers, clients } = scanContracts(repos);
  const contracts = contractLinks(raw, servers, clients);
  raw.links.push(...contracts);
  writeFileSync(tmp, JSON.stringify(raw));
  renameSync(tmp, out); // a reader never sees half a graph
  return { nodes: raw.nodes.length, links: raw.links.length, contracts: contracts.length };
}

export interface GraphResult {
  file: string;
  /** Repos in the graph, and those indexed again this time. */
  repos: string[];
  updated: string[];
  skipped: string[];
  summary: string;
}

interface Built {
  at: string;
  /** Repo -> the commit it was indexed at. */
  commits: Record<string, string>;
}

function readBuilt(factory: string): Built | undefined {
  const f = path.join(graphDir(factory), 'built.json');
  return existsSync(f) && existsSync(graphFile(factory)) ? (JSON.parse(readFileSync(f, 'utf8')) as Built) : undefined;
}

/** When the graph was last brought up to date, or undefined if it was never built. */
export function graphBuiltAt(factory: string): Date | undefined {
  const b = readBuilt(factory);
  return b && new Date(b.at);
}

/**
 * Brings the clones to their default branch and the graph to those commits. Only repos whose
 * commit changed are indexed again, unless `all`. A repo that can't be fetched (offline) is
 * used as it is; one that can't be indexed is left out and named in `skipped`.
 */
export function buildGraph(factory: string, opts: { all?: boolean; exec?: Exec; progress?: Progress } = {}): GraphResult {
  if (!isOn(factory, 'graph')) throw new Error(`the code graph is turned off in this factory, and nothing needs it: agents find code with search. ${howToTurnOn('graph')}`);
  const progress = opts.progress ?? silent;
  const exec = watchExec(opts.exec ?? realExec, progress);
  if (exec('graphify', ['--help'], factory).status !== 0) throw new Error('graphify is not installed. Install it: pipx install "graphifyy[mcp]" (SETUP.md)');
  const before = readBuilt(factory);
  const commits: Record<string, string> = {};
  const updated: string[] = [];
  const skipped: string[] = [];
  const repos: { name: string; dir: string }[] = [];
  const linked = readProject(factory).repos;
  const of = linked.length + 1; // the repos, then joining them
  for (const [i, r] of linked.entries()) {
    progress.step(`${r.name}: code graph`, { n: i + 1, of });
    const dir = path.join(workspaceRoot(factory), r.name);
    if (!existsSync(path.join(dir, '.git'))) {
      skipped.push(`${r.name} (no clone: make init-clone)`);
      continue;
    }
    const branch = r.default_branch ?? 'main';
    const { head, problem: stale } = updateClone(dir, branch, exec);
    if (stale) skipped.push(`${r.name}: ${stale}`);
    if (opts.all || before?.commits[r.name] !== head || !existsSync(indexOf(dir))) {
      excludeGraphOut(dir);
      const problem = index(dir, exec);
      if (problem) {
        skipped.push(`${r.name} (${problem})`);
        continue;
      }
      updated.push(r.name);
    }
    commits[r.name] = head;
    repos.push({ name: r.name, dir });
  }
  if (!repos.length) throw new Error(`no repo could be indexed: ${skipped.join('; ')}`);
  const file = graphFile(factory);
  const same = before && Object.keys(before.commits).sort().join() === Object.keys(commits).sort().join();
  let summary = 'already up to date';
  if (updated.length || !same) {
    progress.step('linking the repos', { n: of, of });
    const n = assemble(repos, file, exec);
    summary = `${repos.length} repos, ${n.nodes} nodes, ${n.links} links, ${n.contracts} of them calls between repos`;
  }
  writeFileSync(path.join(graphDir(factory), 'built.json'), JSON.stringify({ at: new Date().toISOString(), commits } satisfies Built, null, 2) + '\n');
  ensureGraphServer(factory);
  return { file, repos: repos.map((r) => r.name), updated, skipped, summary };
}

/** The ticket's graph: its worktrees, with the clones for the repos it doesn't change. */
export function buildTicketGraph(factory: string, ticket: string, exec: Exec = realExec): string {
  const repos: { name: string; dir: string }[] = [];
  for (const r of readProject(factory).repos) {
    const tree = path.join(worktreesRoot(factory), ticket.toUpperCase(), r.name);
    const clone = path.join(workspaceRoot(factory), r.name);
    if (existsSync(tree)) {
      const problem = index(tree, exec);
      if (problem) throw new Error(`${r.name}: ${problem}`);
      repos.push({ name: r.name, dir: tree });
    } else if (existsSync(indexOf(clone))) repos.push({ name: r.name, dir: clone });
  }
  if (!repos.length) throw new Error(`${ticket} has no indexed repos`);
  const file = ticketGraphFile(factory, ticket);
  assemble(repos, file, exec);
  return file;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const factory = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
  const [cmd, ...args] = process.argv.slice(2);
  try {
    if (cmd === 'mcp-file') {
      console.log(agentMcpFile(factory) ?? '');
      process.exit(0);
    }
    if (cmd !== 'build' || args.some((a) => a !== '--all')) {
      process.stderr.write('usage: graph.ts build [--all]\n');
      process.exit(2);
    }
    const r = await withProgress((progress) => buildGraph(factory, { all: args.includes('--all'), progress }));
    console.log(`graph: ${r.summary}${r.updated.length ? ` (indexed ${r.updated.join(', ')})` : ''} -> ${r.file}`);
    for (const s of r.skipped) console.log(`  warning: ${s}`);
  } catch (e) {
    process.stderr.write(`graph: ${(e as Error).message}\n`);
    process.exit(1);
  }
}

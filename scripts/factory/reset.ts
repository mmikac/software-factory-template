#!/usr/bin/env node
// make reset: back to a factory without a project, so `make init` can start over.
//
//   make reset           shows what goes, asks, then deletes it
//   make reset KEY=1     also forgets the tracker key (.env)
//   make reset FORCE=1   even when ticket work here was never pushed
//   make reset YES=1     without the question (scripts)
//
// Deletes what make init and the factory's runs made: project.yaml, .mcp.json, profiles/,
// workspace/ and .factory/. The template's files, GitHub and the board stay as they are.
// It never needs a readable project.yaml: a broken one is a reason to reset. Agents can't
// run it (.claude/hooks/guard.ts): it also deletes budgets and the circuit breaker.

import { existsSync, readdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath } from 'node:url';
import { isInside, mcpFile, profilesDir, projectFile, workspaceRoot, worktreesRoot } from './paths.ts';
import { runningTickets } from './store.ts';
import { realExec } from './workspace.ts';

export interface ResetOptions {
  key?: boolean;
  force?: boolean;
  confirm: (paths: string[]) => Promise<boolean>;
}

const repos = (dir: string): string[] => (existsSync(dir) ? readdirSync(dir).filter((n) => existsSync(path.join(dir, n, '.git'))) : []);

/** Work that exists only in this workspace: uncommitted changes, and commits on no remote. */
function onlyHere(factory: string): string[] {
  const out: string[] = [];
  const ask = (name: string, dir: string, args: string[], found: (lines: string[]) => string): void => {
    const r = realExec('git', args, dir);
    if (r.status !== 0) out.push(`${name}: could not check it (${r.out.split('\n')[0]})`);
    else if (r.out) out.push(`${name}: ${found(r.out.split('\n'))}`);
  };
  const ws = workspaceRoot(factory);
  // All branches of a clone, so also those of its worktrees and of cleaned-up tickets.
  for (const n of repos(ws)) ask(n, path.join(ws, n), ['log', '--format=%h', '--branches', '--not', '--remotes'], (l) => `${l.length} commit${l.length === 1 ? ' that is' : 's that are'} not pushed`);
  const trees = worktreesRoot(factory);
  for (const ticket of existsSync(trees) ? readdirSync(trees) : []) {
    for (const n of repos(path.join(trees, ticket))) ask(`${ticket}/${n}`, path.join(trees, ticket, n), ['status', '--porcelain'], () => 'uncommitted changes');
  }
  return out;
}

/** Returns what it deleted; nothing when there was nothing to delete or the answer was no. */
export async function reset(factory: string, opts: ResetOptions): Promise<string[]> {
  const state = path.join(factory, '.factory');
  const ws = workspaceRoot(factory);
  const paths = [projectFile(factory), mcpFile(factory), profilesDir(factory), ...(isInside(ws, factory) ? [ws] : []), state, ...(opts.key ? [path.join(factory, '.env')] : [])].filter((p) => existsSync(p));
  if (!paths.length) return [];

  if (existsSync(path.join(state, 'factory.db'))) {
    const running = [...runningTickets(factory)];
    if (running.length) throw new Error(`the factory is still working (${running.join(', ')}). Stop it first (Ctrl-C)`);
  }
  if (!opts.force && paths.includes(ws)) {
    const work = onlyHere(factory);
    if (work.length) throw new Error(`this work is only on this laptop:\n${work.map((w) => `  ${w}`).join('\n')}\nPush what you need, or delete it all with: make reset FORCE=1`);
  }
  if (!(await opts.confirm(paths))) return [];
  for (const p of paths) rmSync(p, { recursive: true, force: true });
  return paths;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const factory = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
  const args = process.argv.slice(2);
  const confirm = async (paths: string[]): Promise<boolean> => {
    console.log('This deletes, from this factory only:');
    for (const p of paths) console.log(`  ${path.relative(factory, p)}`);
    if (args.includes('--yes')) return true;
    if (!process.stdin.isTTY) throw new Error('nobody to ask here; add YES=1 to go ahead');
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    try {
      return /^y(es)?$/i.test((await rl.question('Stop make ui first if it is running. Go ahead? [y/N] ')).trim());
    } finally {
      rl.close();
    }
  };
  try {
    const gone = await reset(factory, { key: args.includes('--key'), force: args.includes('--force'), confirm });
    if (gone.length) {
      const key = existsSync(path.join(factory, '.env')) ? ' Your tracker key is still in .env.' : '';
      console.log(`Done.${key} Start over with: make init`);
    } else console.log('Nothing deleted.');
  } catch (e) {
    process.stderr.write(`reset: ${(e as Error).message}\n`);
    process.exit(1);
  }
}

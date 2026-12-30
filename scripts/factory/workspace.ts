#!/usr/bin/env node
// Ticket worktrees in the project's linked repos, and their checks (spec sections 5 and 10.2).
//
//   node scripts/factory/workspace.ts wt <ticket> [repo,repo]   (make wt T=<ID> [R=...])
//   node scripts/factory/workspace.ts wt-clean <ticket> [--force]
//   node scripts/factory/workspace.ts check [ticket]           (make check T=<ID>; the Stop hook)
//   node scripts/factory/workspace.ts list
//
// Layout:  workspace/<repo>/                       clone (read-only reference)
//          workspace/.worktrees/<TICKET>/<repo>/   one worktree per repo the ticket touches
//          workspace/.worktrees/<TICKET>/ticket.json
// Each worktree is on <prefix><ticket>, from origin/<default branch>; the kind of ticket
// (feature, bugfix, hotfix, chore) decides the prefix.

import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getPath, isOn, loadConfig } from './config.ts';
import { agentEnv } from './env.ts';
import { commandEnv } from './git-env.ts';
import { workspaceRoot, worktreesRoot } from './paths.ts';
import { readProfile } from './profile.ts';
import { watchExec, watchShell, withProgress } from './progress.ts';
import { checkTicket, readProject, type Project, type RepoLink } from './project.ts';
import { openStore } from './store.ts';
import type { Ticket } from './tracker/adapter.ts';
import { openTracker } from './tracker/index.ts';

export type Exec = (cmd: string, args: string[], cwd: string) => { status: number | null; out: string };

const BUFFER = 64 * 1024 * 1024;

/** Brings a clone to the newest commit of `branch`; when that fails it stays usable as it is. */
export function updateClone(dir: string, branch: string, exec: Exec): { head: string; problem?: string } {
  let problem: string | undefined;
  if (exec('git', ['fetch', '--quiet', 'origin', branch], dir).status !== 0) problem = 'fetch failed, using the clone as it is';
  else if (exec('git', ['merge', '--quiet', '--ff-only', `origin/${branch}`], dir).status !== 0) problem = `could not move the clone to origin/${branch}, using it as it is`;
  const head = exec('git', ['rev-parse', 'HEAD'], dir);
  if (head.status !== 0) throw new Error(`git rev-parse in ${dir}: ${head.out}`);
  return { head: head.out, problem };
}

/** `out` is stdout; when the command failed, stderr too, so messages say why. */
export const realExec: Exec = (cmd, args, cwd) => {
  const r = spawnSync(cmd, args, { cwd, env: commandEnv(cmd), encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: BUFFER });
  if (r.error) return { status: null, out: r.error.message };
  return { status: r.status, out: `${r.stdout}${r.status === 0 ? '' : r.stderr}`.trim() };
};

/** Runs a profile command through the shell, streaming nothing; returns its output. */
export type Shell = (command: string, cwd: string) => { status: number | null; out: string };

export const realShell: Shell = (command, cwd) => {
  // Repo code runs here (tests, installs): it gets no tracker key.
  const r = spawnSync('bash', ['-lc', command], { cwd, env: agentEnv(), encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: BUFFER });
  return { status: r.error ? null : r.status, out: `${r.stdout ?? ''}${r.stderr ?? ''}` };
};

export function ticketDir(hub: string, ticket: string): string {
  return path.join(worktreesRoot(hub), ticket.toUpperCase());
}

/** Most urgent first: a bug that is also labelled hotfix is a hotfix. */
const KINDS = ['hotfix', 'bugfix', 'chore', 'feature'] as const;
type Kind = (typeof KINDS)[number];
export type TicketKind = Pick<Ticket, 'type' | 'labels'>;

export function branchPrefix(hub: string, kind: Kind): string {
  return String(getPath(loadConfig(hub), `git.branches.${kind}`) ?? `${kind}/`);
}

/** A label says more than the type; what neither of them tells is a feature. */
function kindOf(hub: string, t: TicketKind): Kind {
  const kinds = new Map(Object.entries((getPath(loadConfig(hub), 'git.ticket_types') ?? {}) as Record<string, string>).map(([k, v]) => [k.toLowerCase(), v]));
  const of = (names: string[]): Kind | undefined => {
    const found = names.map((n) => kinds.get(n.toLowerCase()));
    return KINDS.find((k) => found.includes(k));
  };
  return of(t.labels) ?? of(t.type ? [t.type] : []) ?? 'feature';
}

/** The ticket's branch: the one it already has, or a new one for what kind of ticket it is. */
export function branchFor(hub: string, ticket: string, about: TicketKind = { labels: [] }): string {
  const id = ticket.toUpperCase();
  const known = openStore(hub).prepare('SELECT branch FROM branches WHERE ticket = ?').get(id) as { branch: string } | undefined;
  return known?.branch ?? `${branchPrefix(hub, kindOf(hub, about))}${id.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`;
}

function pickRepos(p: Project, wanted: string[]): RepoLink[] {
  if (!wanted.length) return p.repos;
  const unknown = wanted.filter((w) => !p.repos.some((r) => r.name === w));
  if (unknown.length) throw new Error(`not repos of this project: ${unknown.join(', ')} (repos: ${p.repos.map((r) => r.name).join(', ')})`);
  return p.repos.filter((r) => wanted.includes(r.name));
}

export interface WtResult {
  dir: string;
  branch: string;
  created: string[];
  existing: string[];
  setupWarnings: string[];
}

export function createWorktrees(hub: string, ticket: string, wanted: string[] = [], exec: Exec = realExec, shell = realShell, about?: TicketKind): WtResult {
  const p = readProject(hub);
  checkTicket(p, ticket);
  const repos = pickRepos(p, wanted);
  const ws = workspaceRoot(hub);
  const dir = ticketDir(hub, ticket);
  const branch = branchFor(hub, ticket, about);
  const res: WtResult = { dir, branch, created: [], existing: [], setupWarnings: [] };
  mkdirSync(dir, { recursive: true });
  for (const r of repos) {
    const clone = path.join(ws, r.name);
    const target = path.join(dir, r.name);
    if (existsSync(target)) {
      res.existing.push(r.name);
      continue;
    }
    if (!existsSync(clone)) {
      const c = exec('git', ['clone', '--quiet', r.url, clone], ws);
      if (c.status !== 0) throw new Error(`clone of ${r.name} missing and git clone failed: ${c.out}`);
    }
    const base = r.default_branch ?? 'main';
    exec('git', ['fetch', '--quiet', 'origin', base], clone);
    const hasBranch = exec('git', ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`], clone).status === 0;
    const add = hasBranch
      ? exec('git', ['worktree', 'add', '--quiet', target, branch], clone)
      : exec('git', ['worktree', 'add', '--quiet', '-b', branch, target, `origin/${base}`], clone);
    if (add.status !== 0) throw new Error(`git worktree add for ${r.name} failed: ${add.out}`);
    openStore(hub).prepare('INSERT OR IGNORE INTO branches (ticket, branch) VALUES (?, ?)').run(ticket.toUpperCase(), branch);
    res.created.push(r.name);
    const { profile, errors } = readProfile(hub, r.name);
    if (!profile) res.setupWarnings.push(`${r.name}: ${errors.join('; ')}; no setup run`);
    else if (!profile.approved) res.setupWarnings.push(`${r.name}: profile not approved yet; no setup run`);
    else {
      for (const cmd of profile.setup) {
        const s = shell(cmd, target);
        if (s.status !== 0) res.setupWarnings.push(`${r.name}: setup '${cmd}' failed:\n${s.out.slice(-2000)}`);
      }
    }
  }
  const all = [...new Set([...readTicket(dir).repos, ...res.created, ...res.existing])];
  writeFileSync(path.join(dir, 'ticket.json'), JSON.stringify({ ticket: ticket.toUpperCase(), branch, repos: all }, null, 2) + '\n');
  return res;
}

function readTicket(dir: string): { repos: string[] } {
  const f = path.join(dir, 'ticket.json');
  return existsSync(f) ? (JSON.parse(readFileSync(f, 'utf8')) as { repos: string[] }) : { repos: [] };
}

export function removeWorktrees(hub: string, ticket: string, force = false, exec: Exec = realExec): string[] {
  const p = readProject(hub);
  const dir = ticketDir(hub, ticket);
  if (!existsSync(dir)) return [];
  const removed: string[] = [];
  const present = p.repos.filter((r) => existsSync(path.join(dir, r.name)));
  // Check every worktree first, so a refusal leaves the ticket's worktrees as they were.
  if (!force) {
    const dirty = present.filter((r) => exec('git', ['status', '--porcelain'], path.join(dir, r.name)).out);
    if (dirty.length) throw new Error(`uncommitted changes in ${dirty.map((r) => r.name).join(', ')}. Commit and push them, or use FORCE=1.`);
  }
  for (const r of present) {
    const target = path.join(dir, r.name);
    const rm = exec('git', ['worktree', 'remove', ...(force ? ['--force'] : []), target], path.join(workspaceRoot(hub), r.name));
    if (rm.status !== 0) throw new Error(`git worktree remove ${target} failed: ${rm.out}`);
    removed.push(r.name);
  }
  return removed;
}

/** Ticket worktrees: { ticket, repo, dir }. */
export function listWorktrees(hub: string): { ticket: string; repo: string; dir: string }[] {
  const root = worktreesRoot(hub);
  if (!existsSync(root)) return [];
  const out: { ticket: string; repo: string; dir: string }[] = [];
  for (const t of readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory())) {
    for (const r of readdirSync(path.join(root, t.name), { withFileTypes: true }).filter((d) => d.isDirectory())) {
      out.push({ ticket: t.name, repo: r.name, dir: path.join(root, t.name, r.name) });
    }
  }
  return out;
}

/** A worktree has work to check when it has uncommitted changes or commits not on its base. */
export function hasWork(dir: string, base: string, exec: Exec = realExec): boolean {
  if (exec('git', ['status', '--porcelain'], dir).out) return true;
  const ahead = exec('git', ['rev-list', '--count', `origin/${base}..HEAD`], dir);
  return ahead.status === 0 && Number(ahead.out) > 0;
}

export interface CheckResult {
  ok: boolean;
  report: string[];
}

/**
 * Runs each approved profile's `check` in every worktree with work (of one
 * ticket, or of all tickets). A worktree with work but no
 * approved profile fails: its gate is unknown. With make scan off it is left to the repo's CI.
 */
export function runChecks(hub: string, ticket?: string, exec: Exec = realExec, shell = realShell): CheckResult {
  const p = readProject(hub);
  const report: string[] = [];
  let ok = true;
  const trees = listWorktrees(hub).filter((w) => !ticket || w.ticket === ticket.toUpperCase());
  for (const w of trees) {
    const link = p.repos.find((r) => r.name === w.repo);
    if (!link || !hasWork(w.dir, link.default_branch ?? 'main', exec)) continue;
    const { profile, errors } = readProfile(hub, w.repo);
    if (!profile?.approved && !isOn(hub, 'scan')) {
      report.push(`skip ${w.ticket}/${w.repo}: no approved profile, so only its CI checks it`);
      continue;
    }
    if (!profile || !profile.approved) {
      ok = false;
      report.push(`FAIL ${w.ticket}/${w.repo}: ${profile ? 'profile not approved yet (review it and set approved: true)' : errors.join('; ')}`);
      continue;
    }
    if (!profile.check.length) report.push(`ok   ${w.ticket}/${w.repo}: nothing to run, the review covers it`);
    for (const cmd of profile.check) {
      const r = shell(cmd, w.dir);
      if (r.status === 0) report.push(`ok   ${w.ticket}/${w.repo}: ${cmd}`);
      else {
        ok = false;
        report.push(`FAIL ${w.ticket}/${w.repo}: ${cmd}\n${r.out.split('\n').slice(-60).join('\n')}`);
        break;
      }
    }
    if (profile.ci_only.length) report.push(`     ${w.ticket}/${w.repo}: CI must confirm: ${profile.ci_only.join('; ')}`);
  }
  if (!report.length) report.push('nothing to check: no ticket worktree has changes');
  return { ok, report };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const hub = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
  const [cmd, ticket, ...rest] = process.argv.slice(2);
  try {
    if (cmd === 'wt' && ticket) {
      const r = await withProgress(async (p) => {
        p.step(`worktrees for ${ticket.toUpperCase()}`);
        const about = await openTracker(hub).getTicket(ticket.toUpperCase());
        return createWorktrees(hub, ticket, (rest[0] ?? '').split(',').filter(Boolean), watchExec(realExec, p), watchShell(realShell, p), about);
      });
      console.log(`Ticket ${ticket.toUpperCase()}, branch ${r.branch}`);
      for (const n of r.created) console.log(`  created  ${path.join(r.dir, n)}`);
      for (const n of r.existing) console.log(`  exists   ${path.join(r.dir, n)}`);
      for (const w of r.setupWarnings) console.log(`  warning: ${w}`);
    } else if (cmd === 'wt-clean' && ticket) {
      const removed = removeWorktrees(hub, ticket, rest.includes('--force'));
      console.log(removed.length ? `Removed worktrees: ${removed.join(', ')} (branches kept)` : 'No worktrees to remove.');
    } else if (cmd === 'check') {
      const r = await withProgress((p) => {
        p.step(`checking ${ticket?.toUpperCase() ?? 'every ticket'}`);
        return runChecks(hub, ticket, watchExec(realExec, p), watchShell(realShell, p));
      });
      console.log(r.report.join('\n'));
      process.exit(r.ok ? 0 : 1);
    } else if (cmd === 'list') {
      for (const w of listWorktrees(hub)) console.log(`${w.ticket}\t${w.repo}\t${w.dir}`);
    } else {
      process.stderr.write('usage: workspace.ts wt <ticket> [repos] | wt-clean <ticket> [--force] | check [ticket] | list\n');
      process.exit(2);
    }
  } catch (e) {
    process.stderr.write(`workspace: ${(e as Error).message}\n`);
    process.exit(1);
  }
}
